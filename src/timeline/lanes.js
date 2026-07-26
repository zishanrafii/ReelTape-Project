import { makeId } from '../utils/id.js';

// A Lane is one row of the timeline. It doesn't hold audio itself — audio
// lives on Track (clip) objects in mixer.tracks, each tagged with a
// laneId. The Lane just carries the row-level state: display name, color,
// locked/hidden flags, and which group/folder it belongs to.
export class Lane {
  constructor({ id, name, color, groupId } = {}) {
    this.id = id || makeId('lane');
    this.name = name || 'Track';
    this.color = color || '#E8A33D';
    this.locked = false;
    this.hidden = false;
    this.groupId = groupId || null;
  }
  toJSON() {
    return { id: this.id, name: this.name, color: this.color, locked: this.locked, hidden: this.hidden, groupId: this.groupId };
  }
}

// A TrackGroup is both a "Track Group" (collective mute/solo/lock/color)
// and a "Track Folder" (collapsible — collapsed hides all member lanes'
// rows behind a single summary row). Real DAWs like Logic's Track Stacks
// use one mechanism for both, so this project does too, honestly labelled
// rather than shipping two mechanisms that do the same thing.
export class TrackGroup {
  constructor({ id, name, color } = {}) {
    this.id = id || makeId('group');
    this.name = name || 'Group';
    this.color = color || '#3E7C7C';
    this.collapsed = false;
  }
  toJSON() {
    return { id: this.id, name: this.name, color: this.color, collapsed: this.collapsed };
  }
}

export class LaneManager {
  constructor() {
    /** @type {Lane[]} */
    this.lanes = [];
    /** @type {TrackGroup[]} */
    this.groups = [];
  }

  // Ensures every clip currently in the mixer has a Lane row to live on.
  // Called after loading a project / adding a track so the timeline never
  // has an orphaned clip with no header row.
  syncFromTracks(tracks) {
    const seen = new Set();
    tracks.forEach((t) => {
      if (!t.laneId) t.laneId = t.id;
      seen.add(t.laneId);
      if (!this.lanes.find((l) => l.id === t.laneId)) {
        this.lanes.push(new Lane({ id: t.laneId, name: t.name, color: t.color }));
      }
    });
    // Drop lanes that no longer have any clips (e.g. after delete).
    this.lanes = this.lanes.filter((l) => seen.has(l.id));
  }

  getLane(laneId) {
    return this.lanes.find((l) => l.id === laneId) || null;
  }

  laneClips(tracks, laneId) {
    return tracks.filter((t) => t.laneId === laneId).sort((a, b) => a.offsetSec - b.offsetSec);
  }

  renameLane(laneId, name) {
    const lane = this.getLane(laneId);
    if (lane) lane.name = name;
  }

  setLaneColor(laneId, color, tracks) {
    const lane = this.getLane(laneId);
    if (!lane) return;
    lane.color = color;
    tracks.filter((t) => t.laneId === laneId).forEach((t) => { t.color = color; });
  }

  toggleLock(laneId) {
    const lane = this.getLane(laneId);
    if (lane) lane.locked = !lane.locked;
    return lane ? lane.locked : false;
  }

  toggleHidden(laneId) {
    const lane = this.getLane(laneId);
    if (lane) lane.hidden = !lane.hidden;
    return lane ? lane.hidden : false;
  }

  // Move an existing clip onto another lane (merging two rows, or pulling a
  // clip off a shared lane back onto its own row).
  moveClipToLane(track, laneId) {
    track.laneId = laneId;
  }

  createGroup(name, laneIds = []) {
    const group = new TrackGroup({ name });
    this.groups.push(group);
    laneIds.forEach((id) => {
      const lane = this.getLane(id);
      if (lane) lane.groupId = group.id;
    });
    return group;
  }

  removeGroup(groupId) {
    this.lanes.forEach((l) => { if (l.groupId === groupId) l.groupId = null; });
    this.groups = this.groups.filter((g) => g.id !== groupId);
  }

  toggleCollapsed(groupId) {
    const group = this.groups.find((g) => g.id === groupId);
    if (group) group.collapsed = !group.collapsed;
    return group ? group.collapsed : false;
  }

  groupLanes(groupId) {
    return this.lanes.filter((l) => l.groupId === groupId);
  }

  // Cascades mute/solo/lock to every clip on every lane in a group — the
  // "Track Group" behaviour (collective control), while collapse (above)
  // is the "Track Folder" behaviour (collective visibility).
  applyToGroup(groupId, tracks, fn) {
    const laneIds = this.groupLanes(groupId).map((l) => l.id);
    tracks.filter((t) => laneIds.includes(t.laneId)).forEach(fn);
  }

  toJSON() {
    return { lanes: this.lanes.map((l) => l.toJSON()), groups: this.groups.map((g) => g.toJSON()) };
  }

  static fromJSON(data) {
    const mgr = new LaneManager();
    if (!data) return mgr;
    mgr.lanes = (data.lanes || []).map((l) => Object.assign(new Lane(), l));
    mgr.groups = (data.groups || []).map((g) => Object.assign(new TrackGroup(), g));
    return mgr;
  }
}
