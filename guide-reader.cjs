'use strict';
const { readCellsWarp, quadSampler } = require('./grid-reader.cjs');
function guidedGrid(data,W,H,guide){
  if(!guide || guide.rotation!==0 || !guide.tr || !guide.bl)return null;
  const s=W/guide.width, o={x:guide.origin.x*s,y:guide.origin.y*s}, tx={x:(guide.tr.x-guide.origin.x)*s,y:(guide.tr.y-guide.origin.y)*s}, ty={x:(guide.bl.x-guide.origin.x)*s,y:(guide.bl.y-guide.origin.y)*s};
  const point=(u,v)=>({x:o.x+tx.x*u+ty.x*v,y:o.y+tx.y*u+ty.y*v});
  function lum(u,v){const p=point(u,v),x=Math.round(p.x),y=Math.round(p.y);if(x<0||y<0||x>=W||y>=H)return 255;const i=(y*W+x)*4;return .299*data[i]+.587*data[i+1]+.114*data[i+2];}
  // Projection over a strip inside the corner guides, returning regularly
  // spaced dark ruling peaks. Blocked cells are excluded by requiring narrow peaks.
  function peaks(axis,lo,hi){
    const n=1100,sig=new Float32Array(n);
    for(let a=0;a<n;a++) {let z=0;for(let b=lo;b<hi;b+=2)if((axis===0?lum(a/1000,b/1000):lum(b/1000,a/1000))<140)z++;sig[a]=z/((hi-lo)/2);}
    let smooth=new Float32Array(n);for(let i=1;i<n-1;i++)smooth[i]=(sig[i-1]+sig[i]+sig[i+1])/3;
    const pk=[];for(let i=15;i<n-15;i++){if(smooth[i]<.16||smooth[i]<smooth[i-1]||smooth[i]<smooth[i+1])continue;let l=Math.max(0,i-14),r=Math.min(n-1,i+14),ml=1,mr=1;for(let j=l;j<i;j++)ml=Math.min(ml,smooth[j]);for(let j=i+1;j<=r;j++)mr=Math.min(mr,smooth[j]);if(smooth[i]-Math.max(ml,mr)<.04)continue;if(pk.length&&i-pk[pk.length-1].x<25){if(smooth[i]>pk[pk.length-1].v)pk[pk.length-1]={x:i,v:smooth[i]};}else pk.push({x:i,v:smooth[i]});}
    return pk;
  }
  const xp=peaks(0,70,230), yp=peaks(1,600,760);
  function pitch(p){const gaps=[];for(let i=1;i<p.length;i++){let d=p[i].x-p[i-1].x;if(d>=30&&d<=100)gaps.push(d)}gaps.sort((a,b)=>a-b);return gaps.length>=8?gaps[gaps.length>>1]:0;}
  const dx=pitch(xp),dy=pitch(yp);if(!dx||!dy)return null;
  let cols=Math.round(955/dx); const rows=Math.round(955/dy);
  if(cols<3||cols>40||rows<3||rows>40)return null;
  // Require evidence at most predicted boundaries, excluding blocks and marks.
  function fit(p,n,edgeMin,edgeMax){let best=null;for(let left=16;left<=40;left+=2)for(let right=edgeMin;right<=edgeMax;right+=2){let hit=0;for(let k=0;k<=n;k++){let target=left+k*(right-left)/n;if(p.some(q=>Math.abs(q.x-target)<6))hit++;}if(!best||hit>best.hit)best={hit,left,right};}return best;}
  let fx=null;
  for(let n=cols-1;n<=cols+1;n++) { if(n<3||n>40)continue;let f=fit(xp,n,960,1020);let score=f.hit/(n+1);if(!fx||score>fx.score){fx={...f,score,n};} }
  cols=fx.n;
  const fy=fit(yp,rows,930,1000);if(!fx||!fy||fx.hit/(cols+1)<.55||fy.hit/(rows+1)<.55)return null;
  const bottom=peaks(0,770,930), bdx=pitch(bottom)||dx;
  // The fitted average spacing can stop before the actual last ruling under
  // perspective. Snap the bottom to the last visible line near the guide.
  const endLines=yp.filter(p=>p.x>=930 && p.x<=1030).sort((a,b)=>Math.abs(a.x-fy.right)-Math.abs(b.x-fy.right));
  const bottomPos=endLines.length ? endLines[0].x : fy.right;
  const leftX=fx.left/1000, topY=fy.left/1000, rightTop=fx.right/1000, bottomY=bottomPos/1000;
  // Perspective makes vertical rulings fan out in the lower part of a photo.
  const rightBottom=leftX+cols*(bdx/1000);
  const quad={TL:point(leftX,topY),TR:point(rightTop,topY),BL:point(leftX,bottomY),BR:point(rightBottom,bottomY)};
  // Use the individual horizontal rulings when a complete, regular sequence
  // is visible. Their spacing changes with perspective, so a linear division
  // of the outer quadrilateral can put a tile into the preceding row.
  let rowBounds=null;
  for(let i=0;i+rows<yp.length;i++) {
    const run=yp.slice(i,i+rows+1);
    if(run[0].x>55 || Math.abs(run[rows].x-bottomPos)>18) continue;
    const gaps=run.slice(1).map((p,j)=>p.x-run[j].x);
    if(gaps.some(g=>g<dy*.65 || g>dy*1.4))continue;
    rowBounds=run.map(p=>(p.x/1000-topY)/(bottomY-topY)); break;
  }
  const yAt=r=>{
    if(!rowBounds)return r/rows;
    let i=Math.max(0,Math.min(rows-1,Math.floor(r))), t=r-i;
    return rowBounds[i]+t*(rowBounds[i+1]-rowBounds[i]);
  };
  const sampler=quadSampler(quad),cell=readCellsWarp(data,W,H,(c,r)=>sampler(c/cols,yAt(r)),cols,rows);
  if(cell.startIdx<0||cell.goalIdx<0)return null;
  const kinds=cell.kinds;
  // Misalignment at the edge of a filled block can otherwise make a
  // neighbouring cell look blocked. Guided boards use solid full-cell tiles.
  for(let i=0;i<kinds.length;i++) if(kinds[i]==='wall' && cell.stats[i].cover<.70) kinds[i]='open';
  return {ok:true,nCols:cols,nRows:rows,kinds,startIdx:cell.startIdx,goalIdx:cell.goalIdx,startGuessed:false,goalGuessed:false,quad,rowBounds,method:'guides',quality:Math.min(fx.hit/(cols+1),fy.hit/(rows+1))};
}
module.exports={guidedGrid};
