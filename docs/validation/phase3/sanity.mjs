import { detectBpm } from '/home/claude/work/ReelTape Project/src/ai/bpmDetection.js';
import { detectKey } from '/home/claude/work/ReelTape Project/src/ai/keyDetection.js';
import { detectChords } from '/home/claude/work/ReelTape Project/src/ai/chordDetection.js';
import { exportLrc, importLrcIntoDoc } from '/home/claude/work/ReelTape Project/src/lyrics/lrc.js';
import { LyricsDoc } from '/home/claude/work/ReelTape Project/src/lyrics/lyrics.js';
import { transposeChordToken } from '/home/claude/work/ReelTape Project/src/lyrics/chords.js';
const SR=44100;
const mk=(sec,fn)=>{const d=new Float32Array(SR*sec);for(let i=0;i<d.length;i++)d[i]=fn(i/SR);return {sampleRate:SR,length:d.length,numberOfChannels:1,duration:sec,getChannelData:()=>d};};
const R={};
for (const bpm of [90,120,140]) { const per=60/bpm; const b=mk(20,t=>{const ph=t%per;return ph<0.02?Math.sin(2*Math.PI*1000*ph)*Math.exp(-ph*150):0;}); try{R['bpm_'+bpm]=(await detectBpm(b)).bpm;}catch(e){R['bpm_'+bpm]='ERR '+e.message;} }
const tone=(f,t)=>Math.sin(2*Math.PI*f*t);
const cmaj=mk(8,t=>{const s=Math.floor(t/2)%4;const ch=[[261.63,329.63,392],[349.23,440,523.25],[392,493.88,587.33],[261.63,329.63,392]][s];return ch.reduce((a,f)=>a+tone(f,t),0)*0.2;});
try{const k=await detectKey(cmaj);R.key_CFGC=k.key;}catch(e){R.key_CFGC='ERR '+e.message;}
try{const c=await detectChords(cmaj);R.chords_CFGC=c.progression.map(x=>x.chord).join(' ');}catch(e){R.chords_CFGC='ERR '+e.message;}
const d=new LyricsDoc();d.setFromRawText('hello world\nsecond line');d.lines[0].time=1.5;d.lines[1].time=65.25;
const lrc=exportLrc(d);R.lrc_export=lrc;const d2=new LyricsDoc();try{importLrcIntoDoc(d2,lrc);R.lrc_roundtrip=d2.lines.map(l=>[l.text,l.time]);}catch(e){R.lrc_roundtrip='ERR '+e.message;}
R.transpose={ 'C+2':transposeChordToken('C',2),'Am7+3':transposeChordToken('Am7',3),'D/F#+2':transposeChordToken('D/F#',2),'Bb-1':transposeChordToken('Bb',-1),'F#m+1':transposeChordToken('F#m',1)};
console.log(JSON.stringify(R,null,1));
