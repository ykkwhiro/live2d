import assert from 'node:assert/strict';
import { bootRig } from './m01-baseline.test.mjs';
import { vrmaSource } from '../src/vrma-debug.mjs';
import { toRigWaistMessage } from '../src/waist-input.mjs';

const identity = [0,0,0,1];
const turn = [0,Math.sin(Math.PI/12),0,Math.cos(Math.PI/12)];
const hips = {times:[0,0.001],quats:[identity,turn]};
const clip = {duration:2,hips,nodes:{hips:0},hierarchy:new Map([
  [0,{rest:identity,worldRest:identity,track:hips}]
])};
function run(fps){
  const sample = vrmaSource(clip);
  sample(0,0,true);
  const angles = [];
  for(let i=1;i<=fps;i++) angles.push(sample(i/fps,1/fps).waist.viewAngleDeg);
  return angles;
}
const slow=run(30), fast=run(60);
assert.ok(Math.abs(fast[0]-15)<1e-9);
assert.ok(slow.every((v,i)=>Math.abs(v-fast[i*2+1])<1e-9));
console.log('30/60fps difference at 1s:',Math.abs(slow.at(-1)-fast.at(-1)),'deg');

const queue=[], events={};
const {sandbox,canvas,panel}=await bootRig(s=>{
  s.requestAnimationFrame=fn=>queue.push(fn);
  s.document.addEventListener=s.addEventListener=(name,fn)=>events[name]=fn;
});
const rig=sandbox.RigCore;
const neutral=rig.getUpperBodyPose();
assert.equal(Object.keys(neutral).length,14);
const input=Object.fromEntries(Object.keys(neutral).map((key,i)=>
  [key,{yawDeg:i+1,localDelta:[...turn]}]));
rig.setUpperBodyPose(input);
const pose=rig.getUpperBodyPose();
for(const [key,b] of Object.entries(input)){
  assert.equal(pose[key].yawDeg,b.yawDeg);
  assert.deepEqual([...pose[key].localDelta],turn);
}
pose.head.localDelta[1]=99;
assert.deepEqual([...rig.getUpperBodyPose().head.localDelta],turn);
rig.setUpperBodyPose({hips:{yawDeg:NaN,pitchDeg:Infinity,rollDeg:-Infinity},
  head:null,neck:{world:[1,NaN,0,0]},leftHand:{localDelta:[]}});
assert.deepEqual(rig.getUpperBodyPose(),neutral);
assert.equal(rig.getState().angle,0);
rig.setUpperBodyPose(input);
rig.resetUpperBodyPose();
assert.deepEqual(rig.getUpperBodyPose(),neutral);
assert.equal(rig.getState().externalWaist.active,false);
events.message({data:toRigWaistMessage({viewAngleDeg:22,pitchDeg:60,rollDeg:-4})});
assert.equal(rig.getState().angle,22);
assert.equal(canvas.style.transform,'rotate(-4.00deg) scaleY(0.550)');
events.message({data:{type:'rig-waist-off'}});
assert.equal(canvas.style.transform,'');
console.log('14 bones, invalid values, reset and rig-waist OK');

let draws=0,samples=0,now=0;
const ctx=canvas.getContext('2d'), put=ctx.putImageData.bind(ctx);
ctx.putImageData=(...args)=>{draws++;put(...args);};
function frame(ms,expected){
  assert.equal(queue.length,1);
  draws=0;
  queue.shift()(now+=ms);
  assert.equal(queue.length,1);
  assert.equal(draws,expected);
}
rig.setBodyMotion({hair:true,render:false});
for(let i=0;i<10;i++){
  rig.setMotion(null);
  assert.equal(rig.getPlayback().active,false);
  rig.setMotion(vrmaSource(clip,()=>samples++));
  rig.pause();
  const before=samples;
  frame(500,0);
  assert.equal(rig.getPlayback().time,0);
  rig.pause(false);
  frame(16,1);
  assert.equal(samples,before+1);
}
frame(20,1);
assert.equal(rig.getBodyMotion().clock,0.02);
assert.ok(Math.abs(rig.getUpperBodyPose().hips.yawDeg-30)<1e-9);
sandbox.document.hidden=true;
events.visibilitychange();
frame(5000,0);
sandbox.document.hidden=false;
events.visibilitychange();
frame(5000,1);
assert.equal(rig.getPlayback().time,0.02);
rig.pause();
rig.seek(0.75);
assert.equal(rig.getState().angle,30);
frame(100,0);
assert.equal(rig.getPlayback().time,0.75);
assert.equal(rig.getBodyMotion().clock,0.75);
console.log('10 stop/reselect/pause/resume cycles, 1 draw/frame, visibility and seek OK');

rig.setMotion(null);
rig.setBodyMotion({hair:false,render:false});
sandbox.__rigDebug.seekIdle(1);
const physics=()=>Object.values(sandbox.__rigDebug.getPhysics());
assert.ok(physics().some(p=>p.v!==0));
rig.seek(0.5);
assert.ok(physics().every(p=>p.v===0&&p.x===0));
console.log('seek cleared all physics velocities');
