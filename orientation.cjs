'use strict';
// Detect three hollow square markers; infer orientation without an AI service.
const sharp = require('sharp');
async function detectOrientation(buffer) {
  const {data,info}=await sharp(buffer).rotate().resize({width:1200,height:1200,fit:'inside',withoutEnlargement:true}).greyscale().raw().toBuffer({resolveWithObject:true});
  const w=info.width,h=info.height, points=[];
  for (const threshold of [110,140,165]) {
    const seen=new Uint8Array(w*h), stack=new Int32Array(w*h);
    for(let p=0;p<w*h;p++) {
      if(seen[p] || data[p]<=threshold) continue;
      let len=0; stack[len++]=p;seen[p]=1;
      let count=0,x0=w,y0=h,x1=0,y1=0;
      while(len){ const v=stack[--len],x=v%w,y=(v-x)/w;count++; if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;
        if(x>0 && !seen[v-1]&&data[v-1]>threshold){seen[v-1]=1;stack[len++]=v-1}
        if(x+1<w && !seen[v+1]&&data[v+1]>threshold){seen[v+1]=1;stack[len++]=v+1}
        if(y>0 && !seen[v-w]&&data[v-w]>threshold){seen[v-w]=1;stack[len++]=v-w}
        if(y+1<h && !seen[v+w]&&data[v+w]>threshold){seen[v+w]=1;stack[len++]=v+w}
      }
      const bw=x1-x0+1,bh=y1-y0+1;
      if(bw<7||bh<7||bw>22||bh>22||bw/bh<.65||bw/bh>1.5||count/(bw*bh)<.45)continue;
      const rad=Math.max(3,Math.round(Math.max(bw,bh)*.7));
      if(x0-rad<0||y0-rad<0||x1+rad>=w||y1+rad>=h)continue;
      let dark=0,total=0;
      for(let y=y0-rad;y<=y1+rad;y++)for(let x=x0-rad;x<=x1+rad;x++){
        if(x>=x0&&x<=x1&&y>=y0&&y<=y1)continue;
        total++; if(data[y*w+x]<threshold)dark++;
      }
      const ring=dark/total;if(ring<.96)continue;
      const x=(x0+x1)/2,y=(y0+y1)/2;
      const old=points.find(q=>Math.hypot(q.x-x,q.y-y)<5);
      if(!old) {
        points.push({x,y,size:Math.sqrt(bw*bh),ring});
        if (points.length > 160) return null; // too many possible guides: ambiguous
      }
      else if(ring>old.ring)Object.assign(old,{x,y,size:Math.sqrt(bw*bh),ring});
    }
  }
  let best=null;
  for (let a=0;a<points.length;a++) for(let b=a+1;b<points.length;b++) for(let c=b+1;c<points.length;c++) {
    const triple=[points[a],points[b],points[c]], sizes=triple.map(p=>p.size);
    if(Math.max(...sizes)/Math.min(...sizes)>1.75)continue;
    for(let i=0;i<3;i++){
      const o=triple[i], p=triple[(i+1)%3],q=triple[(i+2)%3],ax=p.x-o.x,ay=p.y-o.y,bx=q.x-o.x,by=q.y-o.y;
      const la=Math.hypot(ax,ay),lb=Math.hypot(bx,by); if(la<Math.min(w,h)*.48||lb<Math.min(w,h)*.48)continue;
      const dot=Math.abs(ax*bx+ay*by)/(la*lb);if(dot>.23)continue;
      const cross=ax*by-ay*bx;const tr=cross>0?p:q, bl=cross>0?q:p;
      // Four detected guides make the orientation ambiguous. The corner
      // opposite the shared corner must have no matching hollow marker.
      const missingX=tr.x+bl.x-o.x, missingY=tr.y+bl.y-o.y;
      const hasFourth=points.some(z => !triple.includes(z) &&
        Math.hypot(z.x-missingX,z.y-missingY)<Math.min(la,lb)*.055 &&
        z.size>Math.min(...sizes)*.65 && z.size<Math.max(...sizes)*1.4);
      if(hasFourth)continue;
      const tx=tr.x-o.x,ty=tr.y-o.y, angle=Math.atan2(ty,tx)*180/Math.PI;
      const nearest=Math.round(angle/90)*90, deviation=Math.abs(angle-nearest); if(deviation>30)continue;
      // A guide trio should describe a large rectangular area; small textile
      // motifs cannot compete with the page-corner geometry.
      const area=Math.abs(cross)/(w*h); const quality=area*(1-dot)*Math.min(...triple.map(z=>z.ring));
      if(!best||quality>best.quality)best={quality,area,dot,deviation,angle,rotation:((360-nearest)%360+360)%360,markers:triple,origin:o,tr,bl,width:w,height:h};
    }
  }
  if(!best||best.area<.18||best.quality<.10)return null;
  return best;
}
module.exports={detectOrientation};
