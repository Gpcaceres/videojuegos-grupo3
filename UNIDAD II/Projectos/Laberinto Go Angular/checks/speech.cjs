const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../frontend/node_modules/typescript');

// Run the actual component logic with browser speech events and timers simulated.
const source = fs.readFileSync(path.join(__dirname, '../frontend/src/main.ts'), 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace(/@Component\([\s\S]*?\r?\nclass App/, 'class App')
  .replace(/@HostListener\([^\n]*?\) async /, 'async ')
  .replace(/bootstrapApplication\(App\)\.catch\(console.error\);/, 'globalThis.App = App;');
const script = ts.transpileModule(source, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;

function setup() {
  const timers = new Map();
  const instances = [];
  let nextTimer = 0;
  class Recognition {
    constructor() { instances.push(this); this.starts = 0; this.stops = 0; }
    start() { this.starts++; }
    stop() { this.stops++; }
  }
  const context = vm.createContext({
    NgZone: class {},
    inject: () => ({run: callback => callback()}),
    window: {webkitSpeechRecognition: Recognition},
    crypto: {randomUUID: () => 'speech-test'},
    setTimeout: callback => { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout: id => timers.delete(id),
  });
  vm.runInContext(script, context);
  const app = new context.App();
  app.mode = 'manual';
  app.StartSpeech();
  return {app, instances, timers, recognition: instances[0], runTimer() {
    const [id, callback] = timers.entries().next().value;
    timers.delete(id); callback();
  }};
}

for (const error of ['network', 'not-allowed', 'audio-capture', 'service-not-allowed', 'aborted']) {
  const {app, recognition, timers} = setup();
  recognition.onerror({error});
  const message = app.speechStatus;
  recognition.onend();
  assert.equal(app.speechStatus, message, error + ': preserve the cause after end');
  assert.equal(timers.size, 0, error + ': no automatic retry');
}
{
  const test = setup();
  test.recognition.onstart();
  assert.match(test.app.speechStatus, /Micrófono activo/);
  test.recognition.onerror({error: 'no-speech'});
  test.recognition.onend();
  test.runTimer();
  assert.equal(test.recognition.starts, 2);
  const commands = [];
  test.app.request = (...args) => commands.push(args);
  test.recognition.onresult({resultIndex: 0, results: [{0: {transcript: ' RIGHT '}}]});
  assert.deepEqual(commands, [['speech', 'right']]);
  test.recognition.onresult({resultIndex: 0, results: [{0: {transcript: 'down,down.'}}]});
  assert.deepEqual(commands.slice(1), [['speech', 'down'], ['speech', 'down']]);
  test.recognition.onresult({resultIndex: 0, results: [{0: {transcript: 'Left!'}}]});
  assert.deepEqual(commands[3], ['speech', 'left']);
  test.recognition.onresult({resultIndex: 0, results: [{0: {transcript: 'look right'}}]});
  assert.deepEqual(commands[4], ['speech', 'look right']);
  for (let i = 0; i < 3; i++) { test.recognition.onend(); test.runTimer(); }
  test.recognition.onend();
  assert.equal(test.timers.size, 0);
  assert.match(test.app.speechStatus, /Pulsa Reactivar/);
}
{
  const test = setup();
  test.recognition.onend();
  const staleEnd = test.recognition.onend;
  const staleResult = test.recognition.onresult;
  test.app.request = () => assert.fail('Old recognition must not submit commands');
  test.app.stop();
  assert.equal(test.timers.size, 0);
  assert.equal(test.recognition.stops, 1);
  staleEnd();
  staleResult({resultIndex: 0, results: [{0: {transcript: 'right'}}]});
  assert.equal(test.timers.size, 0);
  test.app.StartSpeech();
  assert.equal(test.instances.length, 2);
}
console.log('PASS: speech errors, automatic restart, retry limit, commands and cleanup.');
