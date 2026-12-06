import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStemJobs, formatStemName, sanitizeStemFilename, validateStemRegion } from '../src/export/stems.js';
import { Track } from '../src/mixer/track.js';

const track = (id, name, stemCategory = 'other', busId = null) => ({ id, name, stemCategory, busId, buffer: {}, duration: 12 });

test('individual track jobs include only selected tracks with audio', () => {
  const jobs = buildStemJobs({ tracks: [track('a','Guitar'), track('b','Vocal'), { id:'c', buffer:null }], selectedTrackIds:['b'] });
  assert.equal(jobs.length, 1); assert.equal(jobs[0].trackId, 'b'); assert.equal(jobs[0].type, 'track');
});

test('group bus jobs include member tracks only and ignore aux buses', () => {
  const tracks = [track('a','Kick','other','drums'), track('b','Snare','other','drums'), track('c','Voice','vocal','vox')];
  const buses = [{ id:'drums', name:'Drum Bus', type:'group' }, { id:'fx', name:'Reverb', type:'aux' }];
  const jobs = buildStemJobs({ tracks, buses, includeTrackStems:false, includeGroupBusStems:true });
  assert.equal(jobs.length, 1); assert.equal(jobs[0].name, 'Drum Bus'); assert.deepEqual(jobs[0].tracks.map(x=>x.id), ['a','b']);
});

test('instrument and vocal aggregate stems use explicit user categories', () => {
  const tracks = [track('a','Bass','instrument'), track('b','Piano','instrument'), track('c','Lead','vocal'), track('d','FX','other')];
  const jobs = buildStemJobs({ tracks, includeTrackStems:false, includeInstrumentStem:true, includeVocalStem:true });
  assert.deepEqual(jobs.map(x=>x.type), ['instrument','vocal']);
  assert.deepEqual(jobs[0].tracks.map(x=>x.id), ['a','b']);
  assert.deepEqual(jobs[1].tracks.map(x=>x.id), ['c']);
});

test('stem jobs reject empty selections and require an explicit enabled output', () => {
  assert.throws(() => buildStemJobs({ tracks:[track('a','Track')], selectedTrackIds:[] }), /Choose at least one/);
  assert.throws(() => buildStemJobs({ tracks:[track('a','Track')], includeTrackStems:false }), /Choose at least one/);
});

test('region validation accepts open-ended regions and rejects invalid ranges', () => {
  assert.deepEqual(validateStemRegion({ startSec:'2.5', endSec:'' }), { startSec:2.5, endSec:null });
  assert.throws(() => validateStemRegion({ startSec:-1 }), /start/);
  assert.throws(() => validateStemRegion({ startSec:4, endSec:4 }), /greater than/);
});

test('stem naming expands documented tokens and sanitizes unsafe characters', () => {
  assert.equal(formatStemName('{project}_{stem}_{type}_{index}', { project:'My Song!', stem:'Lead Vocal', type:'vocal', index:3 }), 'My_Song_Lead_Vocal_vocal_03');
  const used = new Set();
  assert.equal(sanitizeStemFilename('../Lead Vocal', 'wav', used), 'Lead_Vocal.wav');
  assert.equal(sanitizeStemFilename('../Lead Vocal', 'wav', used), 'Lead_Vocal_2.wav');
});

test('Track stores a validated manual stem category in project JSON', () => {
  const item = new Track({ name:'Lead' }); item.stemCategory = 'vocal';
  assert.equal(item.toJSON().stemCategory, 'vocal');
  item.stemCategory = 'unknown'; item.restoreAutomation();
  assert.equal(item.stemCategory, 'other');
});
