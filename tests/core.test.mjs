// Pure-logic tests: load plugin.js with the SDK and React stubbed out.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const src = await readFile(new URL('../desktop/plugin.js', import.meta.url), 'utf8');
const stubbed = src
  .replace(/import \{[\s\S]*?\} from "@hermes\/plugin-sdk";/, `
    const atom=(v)=>{let x=v;return{get:()=>x,set:(n)=>{x=n}}};
    const DropdownMenu=0,DropdownMenuContent=0,DropdownMenuItem=0,DropdownMenuSeparator=0,DropdownMenuTrigger=0;
    const STATUSBAR_AREAS={right:'statusBar.right'};const useValue=(a)=>a.get();`)
  .replace(/import \{[^}]*\} from "react";/, 'const useEffect=()=>{},useState=(v)=>[v,()=>{}];')
  .replace(/import \{[^}]*\} from "react\/jsx-runtime";/, 'const jsx=(t,p)=>({t,p}),jsxs=jsx;');
const mod = await import('data:text/javascript;base64,' + Buffer.from(stubbed).toString('base64'));

function registerClock(storage) {
  let item;
  mod.default.register({storage, register(value) { item = value; }});
  return item.data.render().p.clock;
}

test('every curated zone is a valid IANA zone, no duplicates', () => {
  for (const tz of mod.ZONES) assert.ok(mod.isValidZone(tz), tz);
  assert.equal(new Set(mod.ZONES).size, mod.ZONES.length);
});

test('city labels come from the IANA id', () => {
  assert.equal(mod.cityOf('America/Argentina/Buenos_Aires'), 'Buenos Aires');
  assert.equal(mod.cityOf('Australia/Brisbane'), 'Brisbane');
  assert.equal(mod.cityOf('UTC'), 'UTC');
});

test('offsets: whole, half-hour, negative, zero', () => {
  const d = new Date('2026-01-15T12:00:00Z');
  assert.equal(mod.offsetOf('Australia/Brisbane', d), 'UTC+10');
  assert.equal(mod.offsetOf('Asia/Kolkata', d), 'UTC+5:30');
  assert.equal(mod.offsetOf('America/Guatemala', d), 'UTC\u22126');
  assert.equal(mod.offsetOf('UTC', d), 'UTC');
});

test('legacy prototype ids migrate to IANA', () => {
  const store = {get:(k)=>({enabled:['guatemala','brisbane'],selected:'brisbane'})[k]};
  assert.deepEqual(mod.loadState(store, 'America/Los_Angeles'),
    {enabled:['America/Guatemala','Australia/Brisbane'], selected:'Australia/Brisbane'});
});

test('fresh install: local zone plus UTC, local selected', () => {
  const store = {get:(k,f)=>f};
  assert.deepEqual(mod.loadState(store, 'Europe/Berlin'), {enabled:['Europe/Berlin','UTC'], selected:'Europe/Berlin'});
  assert.deepEqual(mod.loadState(store, 'UTC'), {enabled:['UTC'], selected:'UTC'});
});

test('junk storage falls back cleanly', () => {
  const store = {get:(k)=>({enabled:['Not/AZone', 42, null], selected:'nope'})[k]};
  assert.deepEqual(mod.loadState(store, 'Asia/Tokyo'), {enabled:['Asia/Tokyo','UTC'], selected:'Asia/Tokyo'});
});

test('uncurated local zone is added to the menu list', () => {
  assert.equal(mod.zoneList('Europe/Dublin')[0], 'Europe/Dublin');
  assert.equal(mod.zoneList('Asia/Tokyo'), mod.ZONES);
});

test('registers one status-bar item with a toggle label', () => {
  const regs = [];
  const store = new Map();
  mod.default.register({register:(c)=>regs.push(c), storage:{get:(k,f)=>store.has(k)?store.get(k):f,set:(k,v)=>store.set(k,v)}});
  assert.equal(regs.length, 1);
  assert.equal(regs[0].area, 'statusBar.right');
  assert.equal(regs[0].data.toggleLabel, 'World clock');
  assert.equal(typeof regs[0].data.render, 'function');
});

test('changing local zones keeps earlier locations in the editor and saved selection', () => {
  // Both ids were local choices on earlier trips and are outside the curated list.
  const enabled = ['Europe/Dublin', 'Pacific/Chatham', 'UTC'];
  const order = mod.zoneList('Asia/Tokyo', enabled);
  assert.ok(order.includes('Europe/Dublin'));
  assert.ok(order.includes('Pacific/Chatham'));
  assert.equal(order.filter(tz => tz === 'UTC').length, 1);
  assert.equal(order.filter(tz => tz === 'Asia/Tokyo').length, 1);
  const store = new Map([['enabled', enabled], ['selected', 'Pacific/Chatham']]);
  const clock = registerClock(store);
  clock.setEnabled([...enabled, 'Asia/Tokyo']);
  assert.deepEqual(new Set(store.get('enabled')), new Set([...enabled, 'Asia/Tokyo']));
  assert.equal(store.get('selected'), 'Pacific/Chatham');
  clock.setEnabled(['Europe/Dublin', 'UTC']);
  assert.ok(store.get('enabled').includes('Europe/Dublin'));
  assert.ok(store.get('enabled').includes(store.get('selected')));
});

test('bad saved values cannot be coerced into legacy ids or prevent loading', () => {
  const junk = [['brisbane'], {toString: 'x'}, 0, true, null];
  assert.deepEqual(mod.normalizeIds([...junk, 'brisbane', 'Australia/Brisbane']), ['Australia/Brisbane']);
  const store = new Map([['enabled', ['UTC', 'brisbane']], ['selected', {toString: 'bad'}]]);
  assert.equal(mod.loadState(store).selected, 'UTC');
});

test('offsets reflect daylight saving changes and quarter hours', () => {
  const winter = new Date('2026-01-08T12:00Z');
  const summer = new Date('2026-07-08T12:00Z');
  assert.equal(mod.offsetOf('America/New_York', winter), 'UTC−5');
  assert.equal(mod.offsetOf('America/New_York', summer), 'UTC−4');
  assert.equal(mod.offsetOf('Pacific/Chatham', winter), 'UTC+13:45');
  assert.equal(mod.offsetOf('Asia/Kathmandu', summer), 'UTC+5:45');
});

test('unreadable preferences allow a session clock without overwriting saved zones', () => {
  let item, writes = 0;
  const storage = {
    get(key) { if (key === 'selected') throw new Error('offline'); return ['Europe/Paris']; },
    set() { writes++; },
  };
  mod.default.register({storage, register(value) { item = value; }});
  assert.equal(item.area, 'statusBar.right');
  const clock = item.data.render().p.clock;
  assert.ok(clock.$enabled.get().includes(clock.$selected.get()));
  clock.setEnabled(['UTC']);
  assert.equal(clock.$selected.get(), 'UTC');
  assert.equal(writes, 0);
  assert.equal(clock.$unsaved.get(), true);
});

test('failed writes remain visible and the next edit resaves the full pair', () => {
  for (const failure of ['exception', 'false']) {
    const values = new Map([['enabled', ['UTC', 'Asia/Tokyo']], ['selected', 'UTC']]);
    let fail = false;
    const storage = {
      get: key => values.get(key),
      set(key, value) {
        if (key === 'selected' && fail) {
          if (failure === 'exception') throw new Error('storage unavailable');
          return false;
        }
        values.set(key, value);
      },
    };
    const clock = registerClock(storage);
    assert.equal(clock.$unsaved.get(), false);
    fail = true;
    clock.setSelected('Asia/Tokyo');
    assert.equal(clock.$selected.get(), 'Asia/Tokyo');
    assert.equal(clock.$unsaved.get(), true);
    fail = false;
    clock.setEnabled(['Asia/Tokyo']);
    assert.equal(clock.$unsaved.get(), false);
    assert.deepEqual(mod.loadState(storage), {enabled:['Asia/Tokyo'], selected:'Asia/Tokyo'});
  }
});

test('unavailable storage at startup never prevents status bar registration', () => {
  for (const storage of [undefined, {get: () => null, set() { throw new Error('unavailable'); }}]) {
    const items = [];
    mod.default.register({storage, register: value => items.push(value)});
    assert.equal(items.length, 1);
    const clock = items[0].data.render().p.clock;
    assert.equal(clock.$unsaved.get(), true);
  }
});

test('retained registrations cannot read or change another clock’s selection', () => {
  const west = new Map([['enabled', ['UTC', 'Europe/Dublin']], ['selected', 'Europe/Dublin']]);
  const east = new Map([['enabled', ['UTC', 'Asia/Tokyo']], ['selected', 'Asia/Tokyo']]);
  let first;
  mod.default.register({storage: west, register(value) { first = value; }});
  const a = first.data.render().p.clock;
  const b = registerClock(east);
  assert.equal(first.data.render().p.clock, a);
  assert.equal(a.$selected.get(), 'Europe/Dublin');
  assert.equal(b.$selected.get(), 'Asia/Tokyo');
  a.setSelected('UTC');
  assert.equal(west.get('selected'), 'UTC');
  assert.equal(east.get('selected'), 'Asia/Tokyo');
  b.setEnabled(['Asia/Tokyo']);
  assert.deepEqual(west.get('enabled'), ['UTC', 'Europe/Dublin']);
  assert.deepEqual(east.get('enabled'), ['Asia/Tokyo']);
});
