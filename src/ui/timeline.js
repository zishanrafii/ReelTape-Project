import { drawStaticWaveformAsync } from './waveform.js';
import { LaneManager } from '../timeline/lanes.js';
import { renderRuler, gridSec } from '../timeline/ruler.js';
import { rippleShiftLane, rippleDelete } from '../timeline/ripple.js';
import { ClipClipboard, duplicateClip } from '../timeline/clipboard.js';
import { quantizeClips } from '../timeline/quantize.js';
import { LoopRegion, renderLoopRegion } from '../timeline/loopRegion.js';

// Full timeline engine: renders every clip grouped onto its lane, a real
// bars/beats ruler, a loop region, and drives all direct-manipulation
// editing (drag to move, drag edges to trim, multi-select, ripple edit).
// Nothing here bakes changes into the underlying AudioBuffer — every op
// only touches offsetSec/trimStart/trimEnd/laneId, same as before.
export class TimelineView {
  constructor(container, mixer, { pxPerSecond = 60, bpm = 100, snap = true } = {}) {
    this.container = container;
    this.mixer = mixer;
    this.pxPerSecond = pxPerSecond;
    this.bpm = bpm;
    this.snap = snap;
    this.ripple = false;
    this.waveformScale = 1;
    this.laneManager = new LaneManager();
    this.loop = new LoopRegion();
    this.clipboard = new ClipClipboard();
    this.selectedIds = new Set();
    this.onChange = null;   // fired after any edit that should be undo-snapshotted + persisted
    this.onSelect = null;   // fired after selection changes
  }

  setZoom(pxPerSecond) { this.pxPerSecond = Math.max(10, Math.min(400, pxPerSecond)); this.render(); }
  setWaveformScale(scale) { this.waveformScale = Math.max(0.3, Math.min(4, scale)); this.render(); }
  setBpm(bpm) { this.bpm = bpm; this.render(); }
  setSnap(on) { this.snap = on; }
  setRipple(on) { this.ripple = on; }

  _snapSeconds(sec) {
    if (!this.snap) return Math.max(0, sec);
    const step = gridSec(this.bpm, 1);
    return Math.max(0, Math.round(sec / step) * step);
  }

  // ---------- selection ----------
  get selectedClips() {
    return this.mixer.tracks.filter((t) => this.selectedIds.has(t.id));
  }
  selectOnly(id) { this.selectedIds = new Set([id]); this._fireSelect(); }
  toggleSelect(id) {
    if (this.selectedIds.has(id)) this.selectedIds.delete(id); else this.selectedIds.add(id);
    this._fireSelect();
  }
  clearSelection() { this.selectedIds.clear(); this._fireSelect(); }
  _fireSelect() { if (this.onSelect) this.onSelect(this.selectedClips); this._paintSelection(); }
  _paintSelection() {
    this.container.querySelectorAll('.clip').forEach((el) => {
      el.classList.toggle('selected', this.selectedIds.has(el.dataset.trackId));
    });
  }

  // ---------- clip commands (used by toolbar buttons in app.js) ----------
  copySelection() { return this.clipboard.copy(this.selectedClips); }
  pasteAtPlayhead(atSec) {
    const targetLane = this.selectedClips[0]?.laneId || null;
    const clones = this.clipboard.paste(atSec, targetLane);
    clones.forEach((c) => this.mixer.addTrack(c));
    this.laneManager.syncFromTracks(this.mixer.tracks);
    this.selectedIds = new Set(clones.map((c) => c.id));
    this.render();
    if (this.onChange) this.onChange();
    return clones.length;
  }
  duplicateSelection() {
    const clones = this.selectedClips.map((t) => duplicateClip(t));
    clones.forEach((c) => this.mixer.addTrack(c));
    this.selectedIds = new Set(clones.map((c) => c.id));
    this.render();
    if (this.onChange) this.onChange();
    return clones.length;
  }
  quantizeSelection(division = 1) {
    const clips = this.selectedClips.length ? this.selectedClips : this.mixer.tracks;
    const moved = quantizeClips(clips, this.bpm, division);
    this.render();
    if (this.onChange) this.onChange();
    return moved;
  }
  deleteSelection() {
    this.selectedClips.forEach((t) => rippleDelete(this.mixer, t, this.ripple));
    this.selectedIds.clear();
    this.laneManager.syncFromTracks(this.mixer.tracks);
    this.render();
    if (this.onChange) this.onChange();
  }
  setLoopToSelection() {
    const clips = this.selectedClips;
    if (!clips.length) return false;
    const start = Math.min(...clips.map((c) => c.offsetSec));
    const end = Math.max(...clips.map((c) => c.offsetSec + c.duration));
    this.loop.set(start, end);
    this.loop.enabled = true;
    this.render();
    return true;
  }
  groupSelection(name) {
    const laneIds = [...new Set(this.selectedClips.map((c) => c.laneId))];
    if (laneIds.length < 2) return null;
    const group = this.laneManager.createGroup(name, laneIds);
    this.render();
    if (this.onChange) this.onChange();
    return group;
  }

  // ---------- render ----------
  render() {
    this.laneManager.syncFromTracks(this.mixer.tracks);
    this.container.innerHTML = '';
    if (!this.mixer.tracks.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'Record or import a take to see it on the timeline.';
      this.container.appendChild(empty);
      return;
    }

    const totalWidth = Math.max(600, (this.mixer.totalDuration + 8) * this.pxPerSecond);

    const ruler = document.createElement('div');
    renderRuler(ruler, { pxPerSecond: this.pxPerSecond, bpm: this.bpm, durationSec: this.mixer.totalDuration });
    this.container.appendChild(ruler);

    const wrap = document.createElement('div');
    wrap.className = 'timeline-wrap';
    wrap.style.position = 'relative';

    const hiddenCount = this.laneManager.lanes.filter((l) => l.hidden).length;
    if (hiddenCount) {
      const bar = document.createElement('div');
      bar.className = 'timeline-hidden-bar';
      bar.textContent = `${hiddenCount} hidden track(s)`;
      wrap.appendChild(bar);
    }

    // Render groups first as a collapsible header; a collapsed group hides
    // its member lanes' rows and shows one summary row instead.
    const renderedLaneIds = new Set();
    this.laneManager.groups.forEach((group) => {
      const memberLanes = this.laneManager.groupLanes(group.id);
      if (!memberLanes.length) return;
      wrap.appendChild(this._renderGroupHeader(group, memberLanes));
      if (!group.collapsed) {
        memberLanes.forEach((lane) => { wrap.appendChild(this._renderLaneRow(lane, totalWidth)); renderedLaneIds.add(lane.id); });
      } else {
        memberLanes.forEach((lane) => renderedLaneIds.add(lane.id));
      }
    });
    this.laneManager.lanes
      .filter((l) => !renderedLaneIds.has(l.id))
      .forEach((lane) => wrap.appendChild(this._renderLaneRow(lane, totalWidth)));

    this.container.appendChild(wrap);
    renderLoopRegion(wrap, this.loop, this.pxPerSecond);
    this._paintSelection();
  }

  _renderGroupHeader(group, memberLanes) {
    const row = document.createElement('div');
    row.className = 'timeline-group-header';
    row.style.borderLeftColor = group.color;

    const collapseBtn = document.createElement('button');
    collapseBtn.className = 'group-collapse-btn';
    collapseBtn.textContent = group.collapsed ? '▶' : '▼';
    collapseBtn.title = 'Collapse/expand folder';
    collapseBtn.addEventListener('click', () => { this.laneManager.toggleCollapsed(group.id); this.render(); });

    const nameEl = document.createElement('span');
    nameEl.className = 'group-name';
    nameEl.textContent = `📁 ${group.name} (${memberLanes.length})`;
    nameEl.title = 'Double-click to rename';
    nameEl.addEventListener('dblclick', () => {
      const name = prompt('Group / folder name:', group.name);
      if (name) { group.name = name; this.render(); if (this.onChange) this.onChange(); }
    });

    const muteBtn = document.createElement('button');
    muteBtn.textContent = 'M';
    muteBtn.title = 'Mute every track in this group';
    muteBtn.addEventListener('click', () => {
      this.laneManager.applyToGroup(group.id, this.mixer.tracks, (t) => { t.muted = !t.muted; });
      this.mixer.refreshLiveMix();
      this.render();
      if (this.onChange) this.onChange();
    });

    const lockBtn = document.createElement('button');
    lockBtn.textContent = '🔒';
    lockBtn.title = 'Lock every track in this group';
    lockBtn.addEventListener('click', () => {
      memberLanes.forEach((l) => { l.locked = !l.locked; });
      this.render();
      if (this.onChange) this.onChange();
    });

    const ungroupBtn = document.createElement('button');
    ungroupBtn.textContent = '✕ Ungroup';
    ungroupBtn.addEventListener('click', () => {
      this.laneManager.removeGroup(group.id);
      this.render();
      if (this.onChange) this.onChange();
    });

    row.append(collapseBtn, nameEl, muteBtn, lockBtn, ungroupBtn);
    return row;
  }

  _renderLaneRow(lane, totalWidth) {
    const row = document.createElement('div');
    row.className = 'timeline-track-row';
    if (lane.hidden) { row.style.display = 'none'; }

    const label = document.createElement('div');
    label.className = 'timeline-track-label';
    label.style.borderLeftColor = lane.color;

    const swatch = document.createElement('input');
    swatch.type = 'color';
    swatch.className = 'lane-color';
    swatch.value = lane.color;
    swatch.addEventListener('input', () => { this.laneManager.setLaneColor(lane.id, swatch.value, this.mixer.tracks); this.render(); if (this.onChange) this.onChange(); });

    const nameEl = document.createElement('span');
    nameEl.className = 'lane-name';
    nameEl.textContent = lane.name;
    nameEl.title = 'Double-click to rename';
    nameEl.addEventListener('dblclick', () => {
      const name = prompt('Track name:', lane.name);
      if (name) { this.laneManager.renameLane(lane.id, name); this.render(); if (this.onChange) this.onChange(); }
    });

    const lockBtn = document.createElement('button');
    lockBtn.className = 'lane-btn' + (lane.locked ? ' on' : '');
    lockBtn.textContent = '🔒';
    lockBtn.title = 'Lock track (prevents editing)';
    lockBtn.addEventListener('click', () => { this.laneManager.toggleLock(lane.id); this.render(); });

    const hideBtn = document.createElement('button');
    hideBtn.className = 'lane-btn';
    hideBtn.textContent = '👁';
    hideBtn.title = 'Hide this track row';
    hideBtn.addEventListener('click', () => { this.laneManager.toggleHidden(lane.id); this.render(); });

    label.append(swatch, nameEl, lockBtn, hideBtn);
    row.appendChild(label);

    const laneEl = document.createElement('div');
    laneEl.className = 'timeline-lane';
    laneEl.style.minWidth = `${totalWidth}px`;
    laneEl.dataset.laneId = lane.id;

    this.laneManager.laneClips(this.mixer.tracks, lane.id).forEach((track) => {
      laneEl.appendChild(this._renderClip(track, lane));
    });

    // Double-click empty lane space to paste clipboard content there.
    laneEl.addEventListener('dblclick', (e) => {
      if (e.target !== laneEl || !this.clipboard.hasContent) return;
      const sec = this._snapSeconds(e.offsetX / this.pxPerSecond);
      this.clipboard.paste(sec, lane.id).forEach((c) => this.mixer.addTrack(c));
      this.render();
      if (this.onChange) this.onChange();
    });

    row.appendChild(laneEl);
    return row;
  }

  _renderClip(track, lane) {
    const clip = document.createElement('div');
    clip.className = 'clip';
    clip.dataset.trackId = track.id;
    clip.style.left = `${track.offsetSec * this.pxPerSecond}px`;
    clip.style.width = `${Math.max(4, track.duration * this.pxPerSecond)}px`;
    if (track.color) clip.style.borderColor = track.color;
    if (lane.locked) clip.classList.add('locked');

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(4, Math.floor(track.duration * this.pxPerSecond));
    canvas.height = Math.max(16, Math.floor(48 * this.waveformScale));
    if (track.buffer) drawStaticWaveformAsync(canvas, track.buffer, '#1A1409');
    clip.appendChild(canvas);

    const nameTag = document.createElement('div');
    nameTag.className = 'clip-name';
    nameTag.textContent = track.name;
    clip.appendChild(nameTag);

    if (!lane.locked) {
      const leftHandle = document.createElement('div');
      leftHandle.className = 'clip-handle left';
      const rightHandle = document.createElement('div');
      rightHandle.className = 'clip-handle right';
      clip.append(leftHandle, rightHandle);
      this._makeTrimmable(leftHandle, track, 'start');
      this._makeTrimmable(rightHandle, track, 'end');
      this._makeDraggable(clip, track, lane);
    }

    clip.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.ctrlKey || e.metaKey) this.toggleSelect(track.id);
      else this.selectOnly(track.id);
    });

    return clip;
  }

  _makeDraggable(clipEl, track, lane) {
    let dragging = false;
    let startX = 0;
    let startOffsetPx = 0;

    const onDown = (clientX) => {
      dragging = true;
      startX = clientX;
      startOffsetPx = track.offsetSec * this.pxPerSecond;
      clipEl.style.cursor = 'grabbing';
    };
    const onMove = (clientX) => {
      if (!dragging) return;
      const deltaPx = clientX - startX;
      const newOffsetSec = this._snapSeconds((startOffsetPx + deltaPx) / this.pxPerSecond);
      const delta = newOffsetSec - track.offsetSec;
      if (this.ripple && delta) rippleShiftLane(this.mixer.tracks, lane.id, track.offsetSec + track.duration, delta, track.id);
      track.offsetSec = newOffsetSec;
      clipEl.style.left = `${newOffsetSec * this.pxPerSecond}px`;
      if (this.ripple) this.render();
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      clipEl.style.cursor = 'grab';
      if (this.onChange) this.onChange();
    };

    clipEl.addEventListener('mousedown', (e) => { if (e.target === clipEl || e.target.tagName === 'CANVAS' || e.target.className === 'clip-name') onDown(e.clientX); });
    window.addEventListener('mousemove', (e) => onMove(e.clientX));
    window.addEventListener('mouseup', onUp);

    clipEl.addEventListener('touchstart', (e) => onDown(e.touches[0].clientX), { passive: true });
    clipEl.addEventListener('touchmove', (e) => onMove(e.touches[0].clientX), { passive: true });
    clipEl.addEventListener('touchend', onUp);
  }

  // Drag a clip's left/right edge to trim non-destructively (adjusts
  // trimStart/trimEnd, never touches the underlying AudioBuffer). Right-edge
  // trims that shorten the clip ripple downstream clips when ripple is on.
  _makeTrimmable(handleEl, track, side) {
    let dragging = false;
    let startX = 0;
    let startTrim = 0;

    const onDown = (clientX, e) => {
      dragging = true;
      startX = clientX;
      startTrim = side === 'start' ? track.trimStart : track.trimEnd;
      if (e) e.stopPropagation();
    };
    const onMove = (clientX) => {
      if (!dragging) return;
      const deltaSec = (clientX - startX) / this.pxPerSecond;
      if (side === 'start') {
        const newStart = Math.max(0, Math.min(track.trimEnd - 0.05, startTrim + deltaSec));
        const offsetDelta = newStart - track.trimStart;
        track.offsetSec += offsetDelta;
        track.trimStart = newStart;
      } else {
        const maxEnd = track.buffer ? track.buffer.duration : startTrim + 999;
        const newEnd = Math.max(track.trimStart + 0.05, Math.min(maxEnd, startTrim + deltaSec));
        const delta = newEnd - track.trimEnd;
        if (this.ripple && delta) rippleShiftLane(this.mixer.tracks, track.laneId, track.offsetSec + track.trimEnd - track.trimStart, delta, track.id);
        track.trimEnd = newEnd;
      }
      this.render();
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      if (this.onChange) this.onChange();
    };

    handleEl.addEventListener('mousedown', (e) => onDown(e.clientX, e));
    window.addEventListener('mousemove', (e) => onMove(e.clientX));
    window.addEventListener('mouseup', onUp);
    handleEl.addEventListener('touchstart', (e) => { e.stopPropagation(); onDown(e.touches[0].clientX); }, { passive: true });
    handleEl.addEventListener('touchmove', (e) => onMove(e.touches[0].clientX), { passive: true });
    handleEl.addEventListener('touchend', onUp);
  }

  drawPlayhead(timelineSec) {
    const lanes = this.container.querySelectorAll('.timeline-lane');
    if (!lanes.length) return;
    let anyPh = this.container.querySelectorAll('.playhead');
    if (anyPh.length !== lanes.length) {
      this.container.querySelectorAll('.playhead').forEach((el) => el.remove());
      lanes.forEach((l) => { const ph = document.createElement('div'); ph.className = 'playhead'; l.appendChild(ph); });
      anyPh = this.container.querySelectorAll('.playhead');
    }
    anyPh.forEach((el) => { el.style.left = `${timelineSec * this.pxPerSecond}px`; });
  }
}
