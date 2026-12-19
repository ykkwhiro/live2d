function check(ok,message){
  if(!ok)throw new Error(message);
}
export function verifyTurn(w,pixels){
  const rig=w.RigCore,face=w.RigFace;
  check(rig.getState().ready,'init');
  rig.pause();
  function changes(a,b,y0,y1){
    let n=0;
    for(let i=y0*864*4;i<y1*864*4;i+=4)
      if(a[i]!==b[i]||a[i+1]!==b[i+1]||a[i+2]!==b[i+2]||a[i+3]!==b[i+3])n++;
    return n;
  }
  let frames=0,holes=0;
  for(const coat of [true,false]){
    rig.setCoat(coat);
    for(const yawDeg of [-45,-22.5,0,22.5,45]){
      const hips={yawDeg};
      rig.setUpperBodyPose({hips});
      const rest=pixels();
      const [nx,ny]=rig.createTurnRig(yawDeg).evaluate().reference.neck.map(Math.round);
      let leftEdge;
      for(const dir of [-1,1]){
        for(const head of [{yawDeg:dir*30},{pitchDeg:dir*20},{rollDeg:dir*12}]){
          rig.setUpperBodyPose({hips,head});
          const a=pixels(),yaw=Math.min(45,Math.max(-45,yawDeg+(head.yawDeg||0)));
          check(rig.getFaceYaw()===yaw,'yaw '+yaw);
          if(yaw!==yawDeg||!head.yawDeg)check(changes(a,rest,0,215)>500,'head '+JSON.stringify(head));
          if(yawDeg===0 && head.yawDeg){
            // At 30 degrees the light chin tip moves half its depth.
            // The darker throat and collar stay on the body centerline.
            const green=(x,y)=>a[4*(864*y+x)+1];
            check(green(nx+dir*13,227)>200 && green(nx,227)<180,'chin arc '+yaw);
            // Trace the light skin above the dark throat across its 40 columns.
            const edge=Array.from({length:40},(_,i)=>{
              let y=232;
              while(y>199 && green(nx-20+i,y)<=199)y--;
              return y;
            });
            const tip=Math.max(...edge);
            const displacement=(edge.indexOf(tip)+edge.lastIndexOf(tip))/2-19.5;
            check(Math.abs(displacement-dir*13)<=0.5,'visible chin '+displacement);
            if(dir<0)leftEdge=edge.reverse();
            else {
              const error=edge.reduce((sum,y,i)=>sum+Math.abs(y-leftEdge[i]),0);
              check(error<=60,'neck profile '+error);
              const overlap=edge.reduce((sum,y,i)=>sum+y-leftEdge[i],0);
              check(Math.abs(overlap)<=20,'neck overlap '+overlap);
            }
            check(green(nx,231)>90,'duplicate chin '+yaw);
            for(let x=nx-6;x<=nx+6;x++){
              const i=4*(864*ny+x);
              check(a[i]===rest[i] && a[i+1]===rest[i+1],'collar '+yaw);
            }
          }
          check(!changes(a,rest,320,480),'torso moved');
          for(let y=ny-22;y<=ny+8;y++)for(let x=nx-10;x<=nx+10;x++){
            const i=4*(864*y+x)+3;
            if(rest[i]>=128&&a[i]===0)holes++;
          }
          frames++;
        }
      }
    }
  }
  check(!holes,'holes '+holes);
  rig.setUpperBodyPose({hips:{yawDeg:-22.5},spine:{yawDeg:2},chest:{yawDeg:6,rollDeg:4,pitchDeg:6},
    upperChest:{yawDeg:2},neck:{yawDeg:5,rollDeg:4,pitchDeg:5},head:{yawDeg:12,rollDeg:7,pitchDeg:8}});
  check(rig.getFaceYaw()===4.5,'chain');
  const normal=pixels();
  for(const expression of ['joy','surprise','worried','angry','shy']){
    face.set({expression});
    check(changes(normal,pixels(),100,240)>20,expression);
  }
  face.set({expression:'normal'});
  for(const k of ['gazeX','gazeY','blinkL','blinkR','browL','browR','audio']){
    face.set({[k]:1});
    const a=pixels();
    check(changes(normal,a,100,240)>5,k);
    check(!changes(normal,a,245,480),'outside face '+k);
    face.set({[k]:0},{draw:false});
  }
  return 'PASS frames='+frames+' holes='+holes+' expressions=6 controls=7';
}

if(typeof window==='undefined'){
  const {bootRig}=await import('./m01-baseline.test.mjs');
  const {canvas,sandbox}=await bootRig(s=>{
    const create=s.document.createElement;
    s.document.createElement=tag=>{
      const el=create(tag);
      if(tag==='canvas'){
        // M01 models pixel buffers only. Browser run also paints vector paths.
        const ctx=el.getContext('2d');
        ctx.createLinearGradient=ctx.createRadialGradient=()=>({addColorStop(){}});
      }
      return el;
    };
  });
  console.log(verifyTurn(sandbox,()=>canvas._lastFrame));
}
