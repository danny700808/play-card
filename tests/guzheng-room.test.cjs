'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Load only the actual pure rule functions. No Firebase initialization, imports or network.
const source = fs.readFileSync(path.join(__dirname, '../functions/coursePortal.js'), 'utf8');
const rules = vm.createContext({});
for (const name of [
  'clean', 'firstArray', 'sourceId', 'roomKind', 'flagTrue', 'normalizePianoType',
  'inferredPianoType', 'configuredPianoType', 'subjectUsesGuzheng', 'roomHasGuzheng',
  'roomSupportsSubject', 'rentalRoomProfile', 'defaultRentalUseOptions',
  'rentalUseAllowsRoom', 'rentalPreferenceAllowsRoom', 'applyGuzhengRentalRooms'
]) {
  const start = source.indexOf('function ' + name + '(');
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start, 'Missing function ' + name);
  vm.runInContext(source.slice(start, end + 2), rules, { filename: 'coursePortal.js' });
}

const kawai = { id: 'K', name: 'KAWAI 直立鋼琴教室' };
const hall = { id: 'H', name: '展演空間' };
const other = { id: 'P', name: 'YAMAHA 平台鋼琴' };
const rooms = [hall, kawai, other];
const bundle = { maps: { subjects: {
  z: { name: '古箏個別課' }, p: { name: '鋼琴' }, d: { name: '爵士鼓' }
} } };
const enabled = {
  roomRulesVersion: 1, rentalEquipment: ['guzheng', 'upright_piano'],
  rentalUseTypes: ['guzheng', 'piano'], allowedSubjectIds: ['z', 'p']
};
const supports = (room, setting) => rules.roomSupportsSubject(room, 'z', bundle, setting);
const allows = (room, setting) => rules.rentalUseAllowsRoom(
  rules.defaultRentalUseOptions(rooms), 'guzheng', room.id, room, setting
);

test('古箏預設只在一般 KAWAI 教室，租借不需搬運確認', () => {
  const uses = rules.defaultRentalUseOptions(rooms);
  assert.deepEqual(Array.from(uses.find(u => u.id === 'guzheng').roomIds), ['K']);
  assert.deepEqual(rooms.filter(r => supports(r, {})), [kawai]);
  assert.deepEqual(rooms.filter(r => allows(r, {})), [kawai]);
  assert.equal(supports({ ...kawai, name: '卡哇伊教室' }, enabled), true);
  for (const kind of ['holding', 'video']) assert.equal(supports(kawai, { ...enabled, kind }), false);
  for (const allowGuzhengMove of [undefined, false, true]) {
    assert.equal(rules.rentalPreferenceAllowsRoom(kawai, enabled, { useType: 'guzheng', allowGuzhengMove }), true);
  }
});

test('展演空間殘留舊設備、用途及科目時，不能排古箏或租古箏', () => {
  const items = [{ id: 'guzheng', roomIds: ['H', 'K'] }, { id: 'band', roomIds: ['H'] }];
  assert.equal(supports(hall, enabled), false);
  assert.equal(rules.rentalUseAllowsRoom(items, 'guzheng', 'H', hall, enabled), false);
  assert.equal(rules.rentalPreferenceAllowsRoom(hall, enabled, { useType: 'guzheng', allowGuzhengMove: true }), false);
  assert.equal(rules.rentalRoomProfile(hall, enabled).equipment.includes('guzheng'), false);
  const result = rules.applyGuzhengRentalRooms(items, rooms, { K: enabled, H: enabled });
  assert.deepEqual(Array.from(result[0].roomIds), ['K']);
  assert.deepEqual(result[1], { id: 'band', roomIds: ['H'] });
});

test('關閉古箏設備會同時阻擋排課與租借，用途與科目各自生效', () => {
  for (const rentalEquipment of [[], ['upright_piano']]) {
    const setting = { ...enabled, rentalEquipment };
    assert.equal(supports(kawai, setting), false);
    assert.equal(allows(kawai, setting), false);
    assert.equal(rules.rentalRoomProfile(kawai, setting).equipment.includes('guzheng'), false);
  }
  const noRental = { ...enabled, rentalUseTypes: ['piano'] };
  const noClass = { ...enabled, allowedSubjectIds: ['p'] };
  assert.equal(allows(kawai, noRental), false);
  assert.equal(supports(kawai, noRental), true);
  assert.equal(allows(kawai, noClass), true);
  assert.equal(supports(kawai, noClass), false);
});

test('保留 KAWAI 直立鋼琴及展演空間爵士鼓與團練用途', () => {
  const setting = { ...enabled, rentalEquipment: ['guzheng', 'acoustic_drums'],
    rentalUseTypes: ['guzheng', 'drums', 'band'], allowedSubjectIds: ['d', 'z'] };
  assert.equal(rules.roomSupportsSubject(kawai, 'p', bundle, enabled), true);
  assert.equal(rules.rentalPreferenceAllowsRoom(kawai, enabled, { useType: 'piano', pianoType: 'upright_piano' }), true);
  assert.equal(rules.roomSupportsSubject(hall, 'd', bundle, setting), true);
  assert.equal(rules.rentalUseAllowsRoom([], 'band', 'H', hall, setting), true);
  assert.equal(rules.rentalPreferenceAllowsRoom(hall, setting, { useType: 'drums', drumType: 'acoustic_drums' }), true);
  assert.equal(rules.rentalPreferenceAllowsRoom(hall, setting, { useType: 'drums', drumType: 'electronic_drums' }), false);
});
