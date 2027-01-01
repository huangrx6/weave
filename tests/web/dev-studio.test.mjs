import test from 'node:test';
import assert from 'node:assert/strict';
import { browserConfig, canDebug, configError, draftText, fileConfig, isDebugOnly, isLive, isLocalBrowserUrl, preview, resolveTargets, samePoint, springDefaults } from '../../web/src/features/dev-studio/studio-model.ts';
import { pushSpatialHistory, readSpatialRoute, sameSpatialLocation, stepSpatialHistory } from '../../web/src/shell/spatial/spatial-types.ts';

test('supported source entry points, commands and attach mode expose distinct actions', () => {
  for (const [file, kind] of [['main.cjs','node'],['src/app.ts','node'],['demo.py','python'],['App.java','java']]) {
    const config = fileConfig(file);
    assert.equal(config.kind, kind);
    assert.equal(canDebug(config), true);
    assert.equal(configError(config, []), '');
    assert.ok(configError({...config,entry:'src/app.vue'}, []));
  }
  const command = fileConfig('src/App.tsx');
  assert.equal(canDebug(command), false);
  assert.equal(command.entry, '');
  const attach = {...fileConfig('App.java'),kind:'java-attach',entry:'',port:5005};
  assert.equal(configError(attach,[]),'');
  assert.match(preview(attach), /127\.0\.0\.1:5005/);
  for (const port of [undefined,0,-8,0.5,65536]) assert.ok(configError({...attach,port},[]));
});

test('launch preview preserves argument boundaries and ordered group membership', () => {
  const first = {...fileConfig('first.mjs'),dir:'api',args:['a b','--debug'],port:4100};
  const second = fileConfig('app.py');
  const all = [second,first];
  const group = {...fileConfig(''),name:'all',kind:'group',members:[first.id,second.id]};
  assert.deepEqual(resolveTargets(group,all),[first,second]);
  assert.match(preview(first), /api.*node first.mjs "a b" --debug.*4100/);
  assert.equal(configError(group,all),'');
  assert.ok(configError(group,[second]));
  assert.ok(configError(group,[first,{...second,kind:'java-attach'}]));
  assert.equal(canDebug(group),false);
});

test('Java JAR launches put VM options before the archive and program arguments after it', () => {
  const jar = {
    ...fileConfig('apps/admin/target/service app.jar'), dir: 'apps/admin', runtime: '/opt/jdk/bin/java',
    vmArgs: ['-Xmx512m', '-Dapp.name=Service A'], args: ['--spring.profiles.active=test', 'a b'],
  };
  assert.equal(jar.kind, 'java-jar');
  assert.equal(configError(jar, []), '');
  assert.equal(isDebugOnly(jar), false);
  assert.equal(canDebug(jar), false);
  assert.equal(preview(jar), 'apps/admin  ›  /opt/jdk/bin/java -Xmx512m "-Dapp.name=Service A" -jar "target/service app.jar" "--spring.profiles.active=test" "a b"');
  assert.match(preview({ ...jar, dir: 'apps/other' }), /-jar "\.\.\/admin\/target\/service app\.jar"/);
  const discovered = { ...fileConfig('target/app.jar'), source: 'Spring Boot' };
  assert.match(preview(discovered), /java -jar target\/app.jar$/);
  const group = { ...fileConfig(''), name: 'stack', kind: 'group', members: [jar.id, discovered.id] };
  assert.equal(configError(group, [jar, discovered]), '');
  assert.deepEqual(resolveTargets(group, [discovered, jar]), [jar, discovered]);
});

test('Java JAR config blocks alternate entry points and keeps passwords out of previews', () => {
  const jar = fileConfig('target/app.jar');
  for (const entry of ['', '/app.jar', '../app.jar', 'Main.java', 'C:\\services\\app.jar']) {
    assert.ok(configError({ ...jar, entry }, []));
  }
  assert.ok(configError({ ...jar, dir: '../project' }, []));
  for (const arg of ['', 'main', '@options', '-jar', '-m', '--module=sample', '--source 21', '-cp', '-classpath', '--class-path', '-Xmx512m\n-jar']) {
    assert.ok(configError({ ...jar, vmArgs: [arg] }, []), arg);
  }
  assert.ok(configError({ ...jar, vmArgs: Array(129).fill('-ea') }, []));
  assert.equal(configError({ ...jar, jasyptSecretName: 'APP_KEY' }, []), '');
  assert.ok(configError({ ...jar, jasyptSecretName: '{{secret:APP_KEY}}' }, []));
  for (const fields of [
    { vmArgs: ['-Djasypt.encryptor.password=sample-only'] },
    { args: ['--jasypt.encryptor.password', 'sample-only'] },
    { args: ['JASYPT_ENCRYPTOR_PASSWORD=sample-only'] },
  ]) {
    const invalid = { ...jar, ...fields };
    assert.match(configError(invalid, []), /Jasypt/);
    assert.doesNotMatch(preview(invalid), /sample-only/);
  }
  const command = { ...fileConfig(''), name: 'app', entry: 'java -Djasypt.encryptor.password=sample-only -jar app.jar' };
  assert.match(configError(command, []), /Jasypt/);
  assert.doesNotMatch(preview(command), /sample-only/);
});

const spring = {
  id: 'orders', name: 'Orders', kind: 'spring-boot', entry: 'apps/orders/pom.xml', mainClass: 'example.Orders',
  dir: 'apps', buildRoot: 'apps', profiles: 'test, local', mavenProfiles: 'ci,cache', port: 8080,
  env: ['REGION=sample-only', 'NOTES=a=b'], jasyptSecretName: 'ORDERS_KEY',
  vmArgs: ['-Xmx512m', '-Dapp.title=Order Demo'], args: ['--spring.servlet.multipart.location=/tmp'],
};

test('Spring Boot fills the matching module without copying launch overrides or guessing between services', () => {
  const { name, entry, dir, buildRoot, mainClass } = spring;
  const orders = { ...spring, source: 'pom.xml', legacyId: 'old-orders' };
  const stock = { ...orders, id: 'stock', entry: 'apps/stock/pom.xml', mainClass: 'example.Stock' };
  const all = [stock, orders];
  for (const config of [
    fileConfig('apps/orders/src/main/java/example/Orders.java'),
    fileConfig('apps/orders/target/orders.jar'),
    { ...fileConfig(''), entry: 'mvn spring-boot:run', dir: 'apps/orders' },
  ]) {
    assert.deepEqual(springDefaults(config, all, ''), { name, entry, dir, buildRoot, mainClass });
  }
  assert.equal(springDefaults(fileConfig(''), all, '').entry, '');
  assert.equal(springDefaults(fileConfig(''), all, stock.entry).mainClass, stock.mainClass);
  assert.equal(springDefaults(fileConfig(''), [spring], spring.entry).entry, '');
});

test('Spring Boot compiles the module and runs its main class directly, including in a launch group', () => {
  assert.equal(configError(spring, []), '');
  assert.equal(canDebug(spring), true);
  assert.equal(isDebugOnly(spring), false);
  assert.equal(configError({ ...fileConfig(''), name: 'stack', kind: 'group', members: [spring.id] }, [spring]), '');
  const text = preview(spring);
  assert.match(text, /构建  apps.*Maven compile.*-Pci,cache/);
  assert.match(text, /运行  apps.*java -Xmx512m "-Dapp.title=Order Demo" "-Dspring.profiles.active=test,local" "-Dserver.port=8080" -cp .* example\.Orders "--spring.servlet.multipart.location=\/tmp"/);
  assert.doesNotMatch(text, /-jar|spring-boot:run|sample-only|ORDERS_KEY|a=b/);
  for (const entry of ['build.gradle', 'build.gradle.kts']) {
    const gradle = { ...spring, entry, buildRoot: undefined, mavenProfiles: undefined, runtime: '/opt/java/bin/java' };
    assert.equal(configError(gradle, []), '');
    assert.match(preview(gradle), /Gradle classes.*\n.*\/opt\/java\/bin\/java/);
    assert.ok(configError({ ...gradle, mavenProfiles: 'ci' }, []));
  }
});

test('Spring Boot rejects conflicting launch options and never displays invalid credentials in previews', () => {
  for (const fields of [
    { entry: 'apps/orders/pom.txt' }, { entry: 'apps/+orders/pom.xml' }, { entry: 'apps/a,b/pom.xml' },
    { mainClass: '' }, { mainClass: 'example.Orders()' }, { buildRoot: 'app' }, { buildRoot: '../' },
    { runtime: '../java' }, { buildTool: '-v' }, { profiles: 'dev,,local' }, { mavenProfiles: 'ci -U' },
    { vmArgs: ['-agentlib:jdwp=transport=dt_socket'] }, { vmArgs: ['-cp'] }, { vmArgs: ['-jar'] },
    { vmArgs: ['-Dspring.profiles.active=prod'] }, { args: ['--server-port=9000'] },
    { env: ['SPRING_PROFILES_ACTIVE=prod'] }, { env: ['SERVER_PORT=1234'] }, { env: ['PORT=1234'] },
    { env: ['NoValue'] }, { env: ['A=1', 'a=2'] }, { env: ['JAVA_TOOL_OPTIONS=-ea'] },
    { env: ['JASYPT_ENCRYPTOR_PASSWORD=sample-only'] }, { env: ['URL=https://u:sample-only@example.com'] },
    { env: ['OPTS=token=sample-only'] }, { args: ['--db.password=sample-only'] }, { args: ['--token', 'sample-only'] },
  ]) {
    const config = { ...spring, ...fields };
    assert.ok(configError(config, []), JSON.stringify(fields));
    assert.doesNotMatch(preview(config), /sample-only/);
  }
});

test('local browser target keeps the page URL and can map a nested source root', () => {
  for (const url of ['http://localhost:5173/', 'https://localhost/ui', 'http://127.0.0.1:8100/demo/', 'https://[::1]:8443/index.html']) {
    assert.equal(isLocalBrowserUrl(url), true, url);
    const config = browserConfig(url, 'packages/web');
    assert.equal(config.kind, 'browser');
    assert.equal(config.entry, url);
    assert.equal(config.dir, 'packages/web');
    assert.deepEqual(config.args, []);
    assert.equal(configError(config, []), '');
    assert.match(preview(config), /packages\/web/);
    assert.ok(preview(config).includes(url));
    for (const fields of [{ dir: '../web' }, { dir: '/tmp' }, { port: 7777 }, { args: ['--flag'] }, { runtime: 'test' }]) {
      assert.ok(configError({ ...config, ...fields }, []));
    }
  }
  assert.equal(browserConfig('https://localhost/').dir, '.');
});

test('browser validation rejects ambiguous addresses, credentials, invalid ports, query strings and fragments', () => {
  for (const url of [
    '', 'localhost:3000', 'https://example.com', 'http://localhost.example.com', 'http://0.0.0.0:8080',
    'http://localhost:0', 'http://localhost:65536', 'http://localhost:000080', 'http://[::1]:',
    'http://user:secret@localhost/', 'http://127.0.0.1/?key=secret', 'http://localhost/#secret',
    'http://127.1/', 'http://2130706433/', 'http://[::ffff:127.0.0.1]', 'file:///index.html',
    'http:///localhost', 'http://localhost\\path', 'http://localhost/ page', 'http://localhost/\n',
  ]) {
    assert.equal(isLocalBrowserUrl(url), false, url);
    const config = browserConfig(url);
    assert.ok(configError(config, []), url);
    assert.doesNotMatch(config.name, /secret/);
  }
});

test('Electron supports an app directory, a file and custom executable with argument boundaries', () => {
  const config = { ...fileConfig('src/main.js'), kind: 'electron', entry: '.', args: ['demo space', '--lang=zh'] };
  for (const entry of ['.', 'app/desktop', 'app/desktop/main.js']) {
    assert.equal(configError({ ...config, entry }, []), '');
  }
  assert.match(preview(config), /"项目内 Electron" \. "demo space" "--lang=zh"/);
  assert.match(preview({ ...config, runtime: '/path with spaces/electron' }), /"\/path with spaces\/electron"/);
  for (const entry of ['', '/app', 'app/../src', 'C:\\app\\main.js']) assert.ok(configError({ ...config, entry }, []));
  for (const arg of ['--inspect=9229', '--user-data-dir=../profile', '--remote-debugging-port=0', '--no-sandbox', '-e', '-r']) {
    assert.ok(configError({ ...config, args: [arg] }, []), arg);
  }
  assert.ok(configError({ ...config, port: 7777 }, []));
  assert.ok(configError({ ...config, dir: '../app' }, []));
});

test('debug-only targets are excluded from launch groups', () => {
  const script = fileConfig('main.ts');
  assert.equal(isDebugOnly(script), false);
  for (const config of [
    browserConfig('http://localhost:5173/'),
    { ...fileConfig('app.js'), kind: 'electron', entry: '.' },
    { ...fileConfig('Main.java'), kind: 'java-attach', port: 5005 },
  ]) {
    assert.equal(isDebugOnly(config), true);
    assert.equal(canDebug(config), true);
    const group = { ...fileConfig(''), name: 'all', kind: 'group', members: [script.id, config.id] };
    assert.deepEqual(resolveTargets(group, [script, config]), [script]);
    assert.ok(configError(group, [script, config]));
  }
});

test('draft includes only explicitly selected variables, even when names repeat', () => {
  const point = {path:'src/app.py',line:5};
  const vars = [{name:'total',value:'80'},{name:'total',value:'40'}];
  assert.doesNotMatch(draftText(point,vars,[]),/total/);
  const selected = draftText(point,vars,[0]);
  assert.match(selected,/src\/app.py:5/);
  assert.match(selected,/total = 80/);
  assert.doesNotMatch(selected,/40/);
  assert.equal(samePoint(point,{...point,path:'app.py'}),false);
  assert.equal(isLive({state:'paused'}),true);
  assert.equal(isLive({state:'stopped'}),false);
});

test('project and conversation code routes restore independently and remain navigable', () => {
  const project = {level:'project',cwd:'/one'};
  const code = {...project,tab:'code'};
  const thread = {...code,level:'board',threadId:'42'};
  assert.equal(sameSpatialLocation(project,code),false);
  const next = pushSpatialHistory({entries:[project],index:0},code);
  assert.deepEqual(stepSpatialHistory(next,-1).next,project);
  const previous = globalThis.window;
  try {
    for (const location of [code,thread]) {
      globalThis.window = {localStorage:{getItem:()=>JSON.stringify(location)}};
      assert.deepEqual(readSpatialRoute(),location);
    }
  } finally { globalThis.window = previous; }
});

test('Maven build selection is independent from Spring runtime parameters and isolated from Gradle', () => {
  const config = { ...spring, buildTool: '~/Tools/Maven 3', mavenSettings: 'config/team dev.xml',
    mavenRepository: '~/.m2/repository', mavenOffline: true };
  assert.equal(configError(config, []), '');
  const [build, launch] = preview(config).split('\n');
  assert.match(build, /"~\/Tools\/Maven 3".*-s "config\/team dev.xml".*-Dmaven.repo.local=~\/.m2\/repository.*-o/);
  assert.doesNotMatch(launch, /team dev.xml|repo.local|sample-only/);
  for (const override of [{ buildTool: '' }, { mavenSettings: 'not.txt' }, { mavenSettings: '../settings.xml' },
    { mavenRepository: 'https://registry.invalid' }, { entry: 'apps/orders/build.gradle.kts' }]) {
    assert.ok(configError({ ...config, ...override }, []));
  }
});

test('service options preview keeps private environment values out of commands and exposes only supported runtime flags', () => {
  for (const [source, option] of [['api.cjs','--enable-source-maps'],['main.py','-Xdev']]) {
    const config = { ...fileConfig(source), env: ['TENANT=example-only'], runtimeArgs: [option], args: ['one two'], port: 8900 };
    assert.equal(configError(config, []), '');
    assert.ok(preview(config).includes(option + ' ' + source + ' "one two"'));
    assert.doesNotMatch(preview(config), /example-only/);
    for (const fields of [{ runtimeArgs: ['-c'] }, { env: ['TOKEN=example-only'] }, { env: ['KEY=1','key=2'] },
      { env: ['SERVER_PORT=9000'] }, { env: ['API=https://a:example-only@localhost'] }]) {
      assert.ok(configError({ ...config, ...fields }, []));
      assert.doesNotMatch(preview({ ...config, ...fields }), /example-only/);
    }
  }
  const single = { ...fileConfig('App.java'), vmArgs: ['-Xmx512m'] };
  assert.equal(configError(single, []), '');
  assert.equal(preview(single), '.  ›  java -Xmx512m App.java');
  assert.ok(configError({ ...single, vmArgs: ['-agentlib:jdwp=transport=dt_socket'] }, []));
});

test('mixed groups can debug source services and reject duplicate ports before launch', () => {
  const web = { ...fileConfig(''), name: 'web', port: 5173, entry: 'npm run dev', packagePort: true };
  const api = { ...fileConfig('app.py'), port: 8080 };
  const group = { ...fileConfig(''), name: 'stack', kind: 'group', members: [web.id, api.id] };
  assert.match(preview(web), /npm run dev -- --port 5173/);
  assert.match(preview({ ...web, entry: 'pnpm run dev', port: 9000 }), /pnpm run dev --port 9000/);
  assert.equal(canDebug(group, [web, api]), true);
  assert.equal(canDebug({ ...group, members: [web.id] }, [web, api]), false);
  assert.equal(configError(group, [web, api]), '');
  assert.match(configError(group, [web, { ...api, port: web.port }]), /5173/);
});
