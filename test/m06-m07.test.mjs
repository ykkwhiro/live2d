import assert from 'node:assert/strict';
import {bootRig} from './m01-baseline.test.mjs';

const {sandbox,canvas}=await bootRig();
const rig=sandbox.RigCore;
rig.setCoat(true);
const pose={chest:{rollDeg:12},leftUpperArm:{rollDeg:9},leftLowerArm:{rollDeg:-20}};
rig.setUpperBodyPose(pose);
const draws=canvas._putCount;
let triangles=0,points=0,closed=0;
function check({width:n,reference,vertices}){
  for(const p of vertices){
    assert.ok(p.every(Number.isFinite));
    points++;
  }
  function triangle(i,j,k){
    function area(v){
      const [a,b]=v[i],[c,d]=v[j],[e,f]=v[k];
      return (c-a)*(f-b)-(d-b)*(e-a);
    }
    const a=area(reference),b=area(vertices);
    if(Math.abs(a)<1e-8){
      assert.ok(Math.abs(b)<1e-8);
      closed++;
    }else{
      assert.ok(a*b>0);
      triangles++;
    }
  }
  for(let i=n+1;i<vertices.length;i++)if(i%n){
    triangle(i-n-1,i-n,i-1);
    triangle(i,i-1,i-n);
  }
}
for(const yaw of [-45,-22.5,0,22.5,45]){
  const turn=rig.createTurnRig(yaw);
  const {reference:r,joints}=turn.evaluate({});
  assert.deepEqual(structuredClone(joints),r);
  assert.equal(Object.keys(r).length,10);
  assert.ok(Object.values(r).flat().every(Number.isFinite));
  const [x,y]=r.chest;
  turn.bind('anchors',[r.shoulderR,r.shoulderL],1,'chest');
  turn.bind('blend',[[x,y+50],[x+8,y+50],[x,y+58],[x+8,y+58]],2,
    (_,Y)=>({chest:129-(Y-y),waist:Y-y}));
  const first=turn.evaluate();
  assert.equal(first.scale,1);
  for(const [i,key] of ['shoulderR','shoulderL'].entries()){
    const [u,v]=r[key],a=Math.PI/15;
    const X=x+Math.cos(a)*(u-x)-Math.sin(a)*(v-y);
    const Y=y+Math.sin(a)*(u-x)+Math.cos(a)*(v-y);
    for(const [p,q] of [first.joints[key],first.meshes[0].vertices[i]])
      assert.ok(Math.hypot(X-p,Y-q)<1e-9);
  }
  assert.ok(first.meshes[1].vertices[0][0]<x);
  for(let i=0;i<100;i++)assert.deepEqual(turn.evaluate(),first);
  first.reference.chest[0]=first.meshes[1].reference[0][0]=999;
  assert.equal(turn.evaluate().reference.chest[0],x);
  assert.equal(turn.evaluate().meshes[1].reference[0][0],x);
  turn.bindLayer('forearm_l','elbowL');
  turn.bindLayer('shoulders','chest');
  const frame=turn.evaluate();
  assert.equal(frame.scale,1);
  for(let i=1;i<100;i++)assert.deepEqual(turn.evaluate(),frame);
  assert.ok(frame.masks.length);
  for(const m of frame.masks)assert.ok(frame.meshes.includes(m));
  for(const m of frame.meshes)check(m);
  const panel=frame.meshes.find(m=>m.name.endsWith('.sleevePanel'));
  assert.equal(panel.vertices.some(([X,Y],i,v)=>i%2&&Math.hypot(X-v[i-1][0],Y-v[i-1][1])>1e-6),yaw!==0);
  for(const m of turn.evaluate({}).meshes)assert.deepEqual(m.vertices,m.reference);
}
// A 180-degree turn of just the right column would invert both triangles.
const guard=rig.createTurnRig(0);
const [cx,cy]=guard.evaluate().reference.chest;
guard.bind('fold',[[cx,cy],[cx+10,cy],[cx,cy+10],[cx+10,cy+10]],2,
  x=>x===cx?'waist':'chest');
const limited=guard.evaluate({chest:{rollDeg:180}});
assert.ok(limited.scale>0&&limited.scale<1);
check(limited.meshes[0]);
assert.equal(canvas._putCount,draws);
assert.ok(closed>0);
console.log({points,triangles,closed});
