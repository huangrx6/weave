// Private integration check. Only supply a trusted local Xforge server tree
// whose modules and Maven test classpath have already been built on this Mac.
import { execFileSync, spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, opendir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';

const modules = ['server-admin', 'server-system', 'server-core', 'server-common'];
const sourceDir = 'server-system/src/main/java/com/xforge/system/file/service/';
const sources = [
  ['FileMetadataExtractor.java', 'if (IMAGE_EXT.contains(extension))'],
  ['FileUploadValidator.java', 'if (currentCount + 1 > maxCount)'],
];

// This is the live application driver. It accepts two ordinary actions on
// stdin and never forms part of the project build or its replay classpath.
const driver = `package localcheck;
import java.io.*;
import java.lang.reflect.Proxy;
import org.springframework.boot.*;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.annotation.*;
import com.xforge.common.exception.BusinessException;
import com.xforge.system.config.service.ConfigService;
import com.xforge.system.file.service.FileMetadataExtractor;
import com.xforge.system.file.service.FileUploadValidator;

@Configuration(proxyBeanMethods = false)
@Import({FileMetadataExtractor.class, FileUploadValidator.class})
public class BootDriver {
    @Bean
    ConfigService configService() {
        return (ConfigService) Proxy.newProxyInstance(ConfigService.class.getClassLoader(),
            new Class<?>[] {ConfigService.class}, (proxy, method, args) -> {
                if (method.getName().equals("getValueByKey") && "sys.file.upload.maxCount".equals(args[0])) return "20";
                if (method.getName().equals("toString")) return "local-config";
                if (method.getName().equals("hashCode")) return System.identityHashCode(proxy);
                if (method.getName().equals("equals")) return proxy == args[0];
                throw new UnsupportedOperationException(method.getName());
            });
    }

    public static void main(String[] ignored) throws Exception {
        try (var context = new SpringApplicationBuilder(BootDriver.class)
                .web(WebApplicationType.NONE).bannerMode(Banner.Mode.OFF).logStartupInfo(false).run()) {
            var extractor = context.getBean(FileMetadataExtractor.class);
            var validator = context.getBean(FileUploadValidator.class);
            var reader = new BufferedReader(new InputStreamReader(System.in));
            System.out.println("BOOT_READY " + SpringBootVersion.getVersion());
            for (String line; (line = reader.readLine()) != null; ) {
                String result;
                if (line.startsWith("classify ")) result = extractor.classify(line.substring(9));
                else if (line.startsWith("validate ")) {
                    try {
                        validator.validateBatchSize(Integer.parseInt(line.substring(9)), 0L);
                        result = "OK";
                    } catch (BusinessException expected) {
                        result = "BusinessException";
                    }
                } else throw new IllegalArgumentException("Unknown driver command");
                System.out.println("BOOT_VALUE " + result);
            }
        }
    }
}
`;

async function classesOnly(from, to) {
  await mkdir(to, { recursive: true });
  for await (const entry of await opendir(from)) {
    const source = path.join(from, entry.name), destination = path.join(to, entry.name);
    if (entry.isDirectory()) await classesOnly(source, destination);
    else if (entry.isFile() && entry.name.endsWith('.class')) await copyFile(source, destination);
  }
}

async function stage(root, cwd) {
  const files = [];
  for (const [name, marker] of sources) {
    const file = sourceDir + name;
    const source = await readFile(path.join(root, file), 'utf8');
    const line = source.split('\n').findIndex(row => row.includes(marker)) + 1;
    if (!line) throw Error('Missing breakpoint marker in ' + name);
    await mkdir(path.join(cwd, sourceDir), { recursive: true });
    await writeFile(path.join(cwd, file), source);
    files.push({ path: file, line });
  }
  const folders = [];
  for (const module of modules) {
    const relative = module + '/target/classes';
    const output = path.join(cwd, relative);
    await classesOnly(path.join(root, relative), output);
    folders.push(output);
  }

  // Surefire can retain pre-move paths to the reactor modules. Only use the
  // dependency JARs, replacing all compiled module roots with the new copy.
  const report = path.join(root, 'server-admin/target/surefire-reports/TEST-com.xforge.admin.PingControllerTest.xml');
  const xml = await readFile(report, 'utf8');
  const cp = xml.match(/<property name="java\.class\.path" value="([^"]+)"/)?.[1];
  if (!cp) throw Error('Missing Surefire java.class.path');
  const jars = cp.split(path.delimiter).filter(file => file.endsWith('.jar'));
  if (!jars.length || !jars.every(file => path.isAbsolute(file) && !/[\x00-\x1f]/.test(file))) {
    throw Error('Expected local Maven dependencies');
  }
  return { files, folders, jars };
}

// Compile and run with only staged classes and the exact JARs in the local
// test classpath. No application resources, launch scripts or login settings.
function sandbox(home, work, jars, command) {
  const bin = path.join(home, 'bin', command);
  const args = ['-D', 'JDK=' + home, '-D', 'WORK=' + work, '-D', 'BIN=' + bin];
  let policy = `(version 1)
(deny default)
(allow process-exec (literal (param "BIN")))
(allow sysctl-read file-read-metadata)
(allow file-read* (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share")
  (subpath "/private/var/db/timezone") (subpath "/Library/Java") (subpath (param "JDK"))
  (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/null") (literal "/dev/zero"))
(allow file-read-data (literal "/") (literal "/dev/fd"))
(allow file-read* file-write* (subpath (param "WORK")))
(allow file-write-data (literal "/dev/null"))
(deny network*)`;
  if (command === 'java') policy += '\n(allow network-bind network-inbound (local ip "localhost:*"))';
  jars.forEach((file, i) => {
    args.push('-D', 'JAR' + i + '=' + file);
    policy += '\n(allow file-read* (literal (param "JAR' + i + '")))';
  });
  return [...args, '-p', policy, bin];
}

function channel(vm) {
  const waiters = [];
  let stopped, port, log = '';
  function stop(error) {
    stopped = error;
    for (const pending of waiters.splice(0)) pending.reject(error);
  }
  function next(timeout) {
    if (stopped) return Promise.reject(stopped);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => stop(Error('Spring driver timed out')), timeout);
      waiters.push({
        resolve(value) { clearTimeout(timer); resolve(value); },
        reject(error) { clearTimeout(timer); reject(error); },
      });
    });
  }
  vm.once('error', stop);
  vm.stdin.on('error', stop);
  vm.stderr.on('data', data => { log = (log + data).slice(-1200); });
  vm.once('close', code => stop(Error('Spring driver exited (' + code + ') ' + log)));
  createInterface({ input: vm.stdout }).on('line', line => {
    const listen = line.match(/^Listening for transport dt_socket at address: (\d+)$/);
    if (listen) port = Number(listen[1]);
    else if (line.startsWith('BOOT_READY ')) {
      if (!port || !line.startsWith('BOOT_READY 4.1.')) return stop(Error('Expected JDWP and Spring Boot 4.1'));
      waiters.shift()?.resolve(port);
    } else if (line.startsWith('BOOT_VALUE ')) waiters.shift()?.resolve(line.slice(11));
    else log = (log + '\n' + line).slice(-1200);
  });
  return {
    ready: next(30000),
    send(input) {
      if (/[\r\n]/.test(input)) throw Error('Expected a single input line');
      const response = next(120000);
      vm.stdin.write(input + '\n');
      return response;
    },
  };
}

export async function startLocalSpring(root) {
  if (!path.isAbsolute(root) || process.platform !== 'darwin' || !process.env.JAVA_HOME) {
    throw Error('Use an absolute server path and JAVA_HOME pointing to JDK 21+ on macOS');
  }
  const home = await realpath(process.env.JAVA_HOME);
  const work = await realpath(await mkdtemp(path.join(os.tmpdir(), 'weave-local-boot-')));
  const cwd = path.join(work, 'xforge-server');
  let vm;
  async function close() {
    if (vm?.pid && vm.exitCode === null && vm.signalCode === null) {
      await new Promise(resolve => {
        const timer = setTimeout(() => vm.kill('SIGKILL'), 3000);
        vm.once('exit', () => { clearTimeout(timer); resolve(); });
        vm.stdin.end();
      });
    }
    await rm(work, { recursive: true, force: true, maxRetries: 3 });
  }
  try {
    const { files, folders, jars } = await stage(root, cwd);
    const temp = path.join(work, 'driver');
    await mkdir(temp);
    await writeFile(path.join(temp, 'BootDriver.java'), driver);
    const env = { HOME: work, TMPDIR: work, LANG: 'en_US.UTF-8' };
    const tool = '/usr/bin/sandbox-exec';
    execFileSync(tool, [...sandbox(home, work, jars, 'javac'), '-J-XX:-UsePerfData', '-J-Xmx192m',
      '--release', '21', '-proc:none', '-d', temp, '-cp', [...folders, ...jars].join(path.delimiter),
      'BootDriver.java'], { cwd: temp, env, timeout: 30000 });
    vm = spawn(tool, [...sandbox(home, work, jars, 'java'), '-Xmx256m', '-XX:-UsePerfData',
      '-XX:ActiveProcessorCount=2', '-Djava.awt.headless=true', '-Duser.home=' + work, '-Djava.io.tmpdir=' + work,
      '-agentlib:jdwp=transport=dt_socket,server=y,suspend=n,address=127.0.0.1:0,allow=127.0.0.1',
      '-cp', [temp, ...folders, ...jars].join(path.delimiter), 'localcheck.BootDriver'], { cwd: temp, env });
    const { ready, send } = channel(vm);
    const port = await ready;
    return { cwd, port, files, classify: extension => send('classify ' + extension),
      validate: count => send('validate ' + count), close };
  } catch (error) {
    await close();
    throw error;
  }
}
