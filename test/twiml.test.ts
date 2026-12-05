import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relayTwiml, relayAttributes, sayHangupTwiml, isProfile, GREETING, xmlEscape, FAILOVER_XML } from '../src/twiml.ts';

const base = { relayUrl: 'wss://paddle.example/relay', actionUrl: 'https://paddle.example/connect-action', params: { mode: 'public', profile: 'baseline' } };

test('baseline TwiML carries the measured P0c profile plus the adopted session features', () => {
  const x = relayTwiml({ ...base, profile: 'baseline' });
  for (const a of ['transcriptionProvider="deepgram"', 'speechModel="nova-3-general"', 'interruptSensitivity="high"',
    'hints="mine,bid,sold,yes"', 'interruptible="any"', 'reportInputDuringAgentSpeech="any"', 'partialPrompts="true"',
    'dtmfDetection="true"', 'turnDetection="true"', 'includeInPrompt="turn-state"', 'speechTimeout="1000"',
    'events="tokens-played speaker-events config-updated"', 'applicationReconnect="true"', 'welcomeGreetingInterruptible="none"',
    'url="wss://paddle.example/relay"', '<Connect action="https://paddle.example/connect-action">']) {
    assert.ok(x.includes(a), a);
  }
  assert.ok(x.includes(FAILOVER_XML), 'explicit en-US backup (P1a item 10 connected)');
  assert.ok(!x.includes('ignoreBackchannel'), 'ignoreBackchannel is unmeasured on one-word bids');
  assert.ok(x.includes('<Parameter name="mode" value="public"/>'));
});

test('greeting teaches the bid first, then discloses the AI and the recording', () => {
  assert.ok(GREETING.indexOf('MINE') < GREETING.indexOf('AI'));
  assert.ok(GREETING.indexOf('AI') < GREETING.indexOf('recorded'));
  assert.ok(GREETING.split(/\s+/).length <= 32);
  assert.ok(relayTwiml({ ...base, profile: 'baseline' }).includes(`welcomeGreeting="${xmlEscape(GREETING)}"`));
});

test('failover probe profiles', () => {
  assert.ok(relayTwiml({ ...base, profile: 'failover-empty' }).includes('<Failover/>'));
  assert.ok(!relayTwiml({ ...base, profile: 'no-failover' }).includes('Failover'));
  assert.match(FAILOVER_XML, /<Failover><Language code="en-US" ttsProvider="google" voice="en-US-Neural2-J" transcriptionProvider="google" speechModel="telephony"\/><\/Failover>/);
});

test('no-turn-detection profile drops only turn detection and its timeout', () => {
  const a = relayAttributes('no-turn-detection');
  assert.equal(a.turnDetection, undefined);
  assert.equal(a.speechTimeout, undefined);
  assert.equal(a.interruptSensitivity, 'high');
});

test('values are XML-escaped', () => {
  const x = relayTwiml({ ...base, profile: 'baseline', params: { mode: '"><Hangup/>' } });
  assert.ok(!x.includes('"><Hangup/>'));
  assert.ok(sayHangupTwiml('a < b & c').includes('a &lt; b &amp; c'));
});

test('isProfile only accepts known profiles', () => {
  assert.ok(isProfile('no-failover'));
  assert.ok(!isProfile('anything'));
  assert.ok(!isProfile(undefined));
});
