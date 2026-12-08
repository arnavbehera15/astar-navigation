'use strict';
// Hand-coded yellow segmentation and font-template matching. No model/API.
const templates=require('./digit-templates.json');
function yellowTiles(data,W,H) {
 const scale=Math.min(1,600/Math.max(W,H)),w=Math.floor(W*scale),h=Math.floor(H*scale),mask=new Uint8Array(w*h);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){let i=(Math.floor(y/scale)*W+Math.floor(x/scale))*4,r=data[i],g=data[i+1],b=data[i+2];if(r>105&&g>95&&r>b*1.19&&g>b*1.16&&Math.abs(r-g)<85)mask[y*w+x]=1;}
 // Close small gaps from the digit and JPEG noise.
 const dil=new Uint8Array(w*h),closed=new Uint8Array(w*h);
 for(let y=2;y<h-2;y++)for(let x=2;x<w-2;x++){let yes=false;for(let dy=-2;dy<=2&&!yes;dy++)for(let dx=-2;dx<=2;dx++)if(mask[(y+dy)*w+x+dx]){yes=true;break}dil[y*w+x]=yes?1:0}
 for(let y=2;y<h-2;y++)for(let x=2;x<w-2;x++){let yes=true;for(let dy=-2;dy<=2&&yes;dy++)for(let dx=-2;dx<=2;dx++)if(!dil[(y+dy)*w+x+dx]){yes=false;break}closed[y*w+x]=yes?1:0}
 const out=[];
 for(let i=0;i<w*h;i++){if(!closed[i])continue;let stack=[i],x0=w,y0=h,x1=0,y1=0,n=0;closed[i]=0;while(stack.length){let p=stack.pop(),x=p%w,y=Math.floor(p/w);n++;x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]){let xx=x+dx,yy=y+dy;if(xx>=0&&xx<w&&yy>=0&&yy<h&&closed[yy*w+xx]){closed[yy*w+xx]=0;stack.push(yy*w+xx)}}}let bw=x1-x0+1,bh=y1-y0+1;if(bw<7||bh<7||bw>w*.12||bh>h*.12||bw/bh<.6||bw/bh>1.65||n/(bw*bh)<.42)continue;out.push({x:x0/scale,y:y0/scale,w:bw/scale,h:bh/scale});}
 return out;
}
function digitAt(data,W,H,box){
 const {x,y,w,h}=box; let samples=[];
 for(let yy=.08;yy<.92;yy+=.08)for(let xx=.08;xx<.92;xx+=.08){let px=Math.max(0,Math.min(W-1,Math.round(x+xx*w))),py=Math.max(0,Math.min(H-1,Math.round(y+yy*h))),i=(py*W+px)*4;samples.push(.299*data[i]+.587*data[i+1]+.114*data[i+2]);}
 samples.sort((a,b)=>a-b);let threshold=samples[Math.floor(samples.length*.8)]*.64;
 let coords=[],xmin=w,ymin=h,xmax=0,ymax=0;
 for(let yy=Math.floor(h*.12);yy<Math.floor(h*.88);yy++)for(let xx=Math.floor(w*.16);xx<Math.floor(w*.84);xx++){let px=Math.max(0,Math.min(W-1,Math.floor(x+xx))),py=Math.max(0,Math.min(H-1,Math.floor(y+yy))),i=(py*W+px)*4,lum=.299*data[i]+.587*data[i+1]+.114*data[i+2];if(lum<threshold){coords.push([xx,yy]);xmin=Math.min(xmin,xx);xmax=Math.max(xmax,xx);ymin=Math.min(ymin,yy);ymax=Math.max(ymax,yy)}}
 if(coords.length<12||ymax-ymin<h*.2||xmax<=xmin)return null;
 const bw=xmax-xmin+1,bh=ymax-ymin+1,bits=new Uint8Array(20*28);
 for(let [xx,yy] of coords){let tx=Math.min(19,Math.floor((xx-xmin)*20/bw)),ty=Math.min(27,Math.floor((yy-ymin)*28/bh));bits[ty*20+tx]=1;}
 let scores=templates.map(t=>{let inter=0,union=0;for(let j=0;j<bits.length;j++){let a=bits[j],b=t.bits[j]==='1';if(a||b)union++;if(a&&b)inter++}return {digit:t.digit,score:union?inter/union:0}}).sort((a,b)=>b.score-a.score);
 return scores[0].score>=.30?scores[0]:null;
}
function uvFor(quad,x,y){let u=.5,v=.5;for(let k=0;k<15;k++){let {TL:a,TR:b,BL:c,BR:d}=quad,px=(1-u)*(1-v)*a.x+u*(1-v)*b.x+(1-u)*v*c.x+u*v*d.x,py=(1-u)*(1-v)*a.y+u*(1-v)*b.y+(1-u)*v*c.y+u*v*d.y,ux=(1-v)*(b.x-a.x)+v*(d.x-c.x),uy=(1-v)*(b.y-a.y)+v*(d.y-c.y),vx=(1-u)*(c.x-a.x)+u*(d.x-b.x),vy=(1-u)*(c.y-a.y)+u*(d.y-b.y),det=ux*vy-vx*uy;if(Math.abs(det)<1e-7)return null;let ex=x-px,ey=y-py;u+=(ex*vy-ey*vx)/det;v+=(ux*ey-uy*ex)/det}return {u,v};}
function readWeights(data,W,H,result){
 const costs=new Array(result.nCols*result.nRows).fill(1), detected=[],warnings=[];
 if(!result.quad)return {costs,detected,warnings:['Cell boundaries unavailable; yellow weights could not be placed.']};
 for(const box of yellowTiles(data,W,H)){
  let p=uvFor(result.quad,box.x+box.w/2,box.y+box.h/2);if(!p||p.u<0||p.v<0||p.u>=1||p.v>=1)continue;
  let c=Math.floor(p.u*result.nCols),r=Math.floor(p.v*result.nRows);
  if(result.rowBounds) {
    const bounds=result.rowBounds;
    r=bounds.findIndex((v,j)=>j<result.nRows && p.v>=v && p.v<bounds[j+1]);
    if(r<0)continue;
  }
  let i=r*result.nCols+c;
  const d=digitAt(data,W,H,box);if(!d){warnings.push(`Unreadable yellow tile near row ${r+1}, column ${c+1}.`);continue}
  if(i===result.startIdx||i===result.goalIdx){warnings.push(`Yellow tile overlaps a marker near row ${r+1}, column ${c+1}.`);continue;}
  if(detected.some(t=>t.index===i)){warnings.push(`Multiple yellow tiles appear in row ${r+1}, column ${c+1}.`);continue;}
  costs[i]=d.digit; result.kinds[i]='open';detected.push({index:i,value:d.digit,confidence:d.score});
 }
 return {costs,detected,warnings};
}
module.exports={yellowTiles,digitAt,readWeights};
