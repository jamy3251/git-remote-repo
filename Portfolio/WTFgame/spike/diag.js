const NS = require('./sim.js'); const DT=1/60;
const T = NS.NOODLES.ramen, W = 32*T.mass*NS.G;
for (const sub of [8,16]) {
  const S = NS.create({type:'ramen',strands:1,nodes:32,bowl:false,selfCollide:false,substeps:sub});
  for (let k=0;k<32;k++){S.x[k*3]=0;S.x[k*3+1]=0.6-k*T.seg;S.x[k*3+2]=0;} S.xp.set(S.x);
  let out=[];
  for (let f=0;f<600;f++){ NS.step(S,DT,NS.makeHand(-0.02,0.6,0,Math.PI/2,0,0.011,0.2));
    if ([5,30,60,120,240,599].includes(f)) out.push(`f${f}:${(S.load/W).toFixed(3)}`); }
  // ripple over the last second
  let mn=9,mx=0; for (let f=0;f<60;f++){NS.step(S,DT,NS.makeHand(-0.02,0.6,0,Math.PI/2,0,0.011,0.2)); mn=Math.min(mn,S.load/W); mx=Math.max(mx,S.load/W);}
  console.log('sub',sub,'load/W over time',out.join(' '),'| last-second range',mn.toFixed(3),mx.toFixed(3),'pinned',S.pinned);
}
