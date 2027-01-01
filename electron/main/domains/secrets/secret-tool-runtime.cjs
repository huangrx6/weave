/**
 * Keep credential expansion outside Durable's persisted tool intent.
 * This is a data-handling boundary for trusted Node tools, not a sandbox.
 */
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { createSecretRedactor, expandSecretReferences } = require('./vault-store.cjs');

// Temporary chat may re-install tools from a protected runtime snapshot.
const protectedExecutors = new WeakSet();
const callSecrets = new WeakMap();

// A managed command's stream outlives the tool result. Give it a separate
// redactor from the exact expansion snapshot, even if the vault rotates.
function createToolOutputRedactor(api) {
  const secrets = callSecrets.get(api) || {};
  return {
    ...createSecretRedactor(secrets),
    singleLine: Object.values(secrets).every(value => !value.includes('\n')),
  };
}

function protectTool(tool, readSecrets) {
  if (protectedExecutors.has(tool.execute)) return tool;
  const wrapped = {
    ...tool,
    async execute(args, api, context) {
      const secrets = await readSecrets();
      const { value } = expandSecretReferences(args, secrets);
      // With nothing to mask, keep Durable's native output window and spill handling.
      if (!Object.keys(secrets || {}).length) return tool.execute(value, api, context);
      const redactor = createSecretRedactor(secrets);
      const decoder = new TextDecoder();
      let retained;
      const safeApi = {
        ...api,
        // Redaction needs every chunk. Nested shell calls must not read raw
        // spill data back into structuredOutput in place of this stream.
        outputWindow: undefined,
        output(chunk, skipped) {
          const text = typeof chunk === 'string' ? decoder.decode() + chunk : decoder.decode(chunk, { stream: true });
          const safe = redactor.push(text);
          if (safe || skipped) api.output(safe, skipped);
        },
        retainedOutput() {
          retained = api.retainedOutput();
          return retained;
        },
        details: (details, ...rest) => api.details(redactor.redact(details), ...rest),
        diagnostic: (diagnostic) => api.diagnostic(redactor.redact(diagnostic)),
        // Nested calls persist their input before executing. Restore references
        // here; the child's own execution wrapper expands them again.
        executeTool: (name, argumentsValue, ...rest) => (
          api.executeTool(name, redactor.redact(argumentsValue), ...rest)
        ),
      };
      try {
        let result;
        try {
          callSecrets.set(safeApi, secrets);
          result = await tool.execute(value, safeApi, context);
        } finally {
          callSecrets.delete(safeApi);
          const tail = redactor.push(decoder.decode(), true);
          if (tail) api.output(tail);
        }
        // bash and powershell copied the retained output before the final
        // credential suffix was flushed. Use the same tail the model receives.
        if (retained && result?.structuredOutput?.output === retained.text
          && result.structuredOutput.truncated === retained.truncated) {
          const { text, truncated } = api.retainedOutput();
          result = { ...result, structuredOutput: { ...result.structuredOutput, output: text, truncated } };
        }
        return redactor.redact(result);
      } catch (error) {
        throw new Error(redactor.redact(error instanceof Error ? error.message : String(error)));
      }
    },
  };
  protectedExecutors.add(wrapped.execute);
  return wrapped;
}

function createSecretAwareRegistry(registry, readSecrets = () => getStudioDatabase().readSecretValuesAsync()) {
  return {
    snapshot: () => registry.snapshot(),
    subscribe: (listener) => registry.subscribe(listener),
    uninstall: (extension) => registry.uninstall(extension),
    install(extension) {
      registry.install({
        ...extension,
        ...(extension.tools ? { tools: extension.tools.map((tool) => protectTool(tool, readSecrets)) } : {}),
      });
    },
  };
}

module.exports = { createSecretAwareRegistry, createToolOutputRedactor };
