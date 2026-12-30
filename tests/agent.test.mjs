// Run with: node --test tests/agent.test.mjs   (the sandbox itself needs a browser)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

function agent(replies) {
    const requests = [];
    const context = vm.createContext({
        console, setTimeout, clearTimeout, EventTarget, window: {}, document: { addEventListener() {} },
        fetch: async (url, options) => {
            requests.push(JSON.parse(options.body));
            return { ok: true, json: async () => ({ choices: [{ message: replies.shift() }] }) };
        },
    });
    vm.runInContext(readFileSync(new URL('../agent.js', import.meta.url), 'utf8'), context);
    const app = Object.create(vm.runInContext('GyaanSetu', context).prototype);
    const conversation = { messages: [] };
    Object.assign(app, {
        tools: app.initializeTools(), elements: {}, displayMessage() {}, updateConversationList() {}, updatePerformanceDisplay() {},
        executeCode: async ({ code }) => ({ result: `ran ${code}`, logs: [] }),
        state: {
            conversations: new Map([['c', conversation]]), currentConversationId: 'c', performance: {},
            settings: { llm: { provider: 'aipipe', apiKey: 'test', model: 'm', maxTokens: 10, temperature: 0 } },
        },
    });
    app.addMessage('user', 'What is 2+2?', 'c');
    return { app, conversation, requests };
}
const call = (id, args) => ({ id, type: 'function', function: { name: 'execute_code', arguments: args } });
const plain = (value) => JSON.parse(JSON.stringify(value));

test('the model gets the tools, and the result of its call in the next request', async () => {
    const { app, requests } = agent([{ content: null, tool_calls: [call('a', '{"code":"2+2"}')] }, { content: 'It is 4.' }]);
    await app.agentLoop('c');
    assert.deepEqual(requests[0].tools.map((t) => t.function.name), ['execute_code']);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].messages.map((m) => m.role), ['user', 'assistant', 'tool']);
    assert.equal(requests[1].messages[1].tool_calls[0].id, 'a');
    assert.equal(requests[1].messages[2].tool_call_id, 'a');
    assert.equal(JSON.parse(requests[1].messages[2].content).result, 'ran 2+2');
});

test('several calls in one answer keep their order and ids', async () => {
    const { app, requests } = agent([{ content: 'Two runs.', tool_calls: [call('a', '{"code":"1"}'), call('b', '{"code":"2"}')] }, { content: 'Done.' }]);
    await app.agentLoop('c');
    assert.deepEqual(requests[1].messages.slice(2).map((m) => m.tool_call_id), ['a', 'b']);
});

test('broken arguments are reported to the model', async () => {
    const { app, requests } = agent([{ content: null, tool_calls: [call('a', '{"code":')] }, { content: 'Sorry.' }]);
    await app.agentLoop('c');
    assert.match(JSON.parse(requests[1].messages[2].content).error, /not valid JSON/);
});

test('a call whose result was deleted is sent as plain text', async () => {
    const { app, conversation, requests } = agent([{ content: null, tool_calls: [call('a', '{"code":"1"}')] }, { content: 'Done.' }, { content: 'Hi.' }]);
    await app.agentLoop('c');
    conversation.messages = conversation.messages.filter((m) => m.role !== 'tool');
    app.addMessage('user', 'Hello', 'c');
    await app.agentLoop('c');
    const last = plain(requests.at(-1).messages);
    assert.ok(last.every((m) => m.role !== 'tool' && !m.tool_calls));
});

test('the loop stops after 5 steps', async () => {
    const { app, conversation, requests } = agent(Array.from({ length: 9 }, (_, i) => ({ content: null, tool_calls: [call(`c${i}`, '{"code":"1"}')] })));
    await app.agentLoop('c');
    assert.equal(requests.length, 5);
    assert.match(conversation.messages.at(-1).content, /Stopped after 5 steps/);
});
