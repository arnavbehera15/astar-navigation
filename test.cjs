'use strict';
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {readFile} = require('node:fs/promises');
const expected = require('./test/expected.json');
const port = 39983;
const child = spawn(process.execPath,['server.cjs'], {cwd:__dirname,env:{...process.env,PORT:String(port)},stdio:'ignore'});
async function main(){
  let ready = false;
  for (let i=0;i<100;i++) {
    try { let r=await fetch(`http://127.0.0.1:${port}/health`); if(r.ok){ready=true;break;} } catch(_) {}
    await new Promise(r=>setTimeout(r,100));
  }
  assert(ready,'Server did not start');
  const form = new FormData();
  form.append('image',new Blob([await readFile(__dirname+'/test/grid.png')],{type:'image/png'}),'grid.png');
  const res=await fetch(`http://127.0.0.1:${port}/api/recognize`,{method:'POST',body:form});
  const result=await res.json();
  assert.equal(res.status,200,JSON.stringify(result));
  assert.equal(result.nCols,expected.cols); assert.equal(result.nRows,expected.rows); assert.deepEqual(result.kinds,expected.kinds);
  // Regression cases include blocks in the first row and last column, clusters
  // near the edge, and small specks. Compare every cell, not just dimensions.
  for (const c of require('./test/boundary-expected.json')) {
    const f = new FormData();
    f.append('image',new Blob([await readFile(__dirname+'/test/'+c.file)],{type:'image/png'}),c.file);
    const response = await fetch(`http://127.0.0.1:${port}/api/recognize`,{method:'POST',body:f});
    const grid = await response.json();
    assert.equal(response.status,200,JSON.stringify(grid));
    assert.equal(grid.nCols,c.cols,c.file+' columns');
    assert.equal(grid.nRows,c.rows,c.file+' rows');
    assert.deepEqual(grid.kinds,c.kinds,c.file+' cell types');
  }
  // Optional: set GRID_TEST_IMAGE to the user's test photo. The photo is not
  // included in the repository or deployment bundle.
  if (process.env.GRID_TEST_IMAGE) {
    const rows = ["......#.....", ".S..........", "...##.......", "............", ".....#..#...", "......#.....", "...#........", ".......#....", "...........G"];
    const expectedKinds = Array.from(rows.join(''), ch => ({'.':'open','#':'wall',S:'start',G:'goal'})[ch]);
    const form = new FormData();
    form.append('image',new Blob([await readFile(process.env.GRID_TEST_IMAGE)],{type:'image/jpeg'}),'photo.jpg');
    const response = await fetch(`http://127.0.0.1:${port}/api/recognize`,{method:'POST',body:form});
    const grid = await response.json();
    assert.equal(response.status,200,JSON.stringify(grid));
    assert.equal(grid.nCols,12); assert.equal(grid.nRows,9);
    assert.deepEqual(grid.kinds,expectedKinds,'photo cell types');
    console.log('PASS: supplied photo matches all 108 cell types.');
  }
  // Synthetic asymmetric corner guides exercise all quarter-turns, and four
  // guides must be rejected as orientation is no longer distinguishable.
  const sharp = require('sharp');
  for (const numGuides of [3,4]) {
    const coords = [[50,50],[750,50],[50,550],[750,550]].slice(0,numGuides);
    const svg = `<svg width="800" height="600" xmlns="http://www.w3.org/2000/svg"><rect width="800" height="600" fill="white"/>${coords.map(([x,y]) => `<rect x="${x-26}" y="${y-26}" width="52" height="52" fill="black"/><rect x="${x-8}" y="${y-8}" width="16" height="16" fill="white"/>`).join('')}</svg>`;
    const img=await sharp(Buffer.from(svg)).png().toBuffer();
    for(const deg of [0,90,180,270]) {
      const rotated=deg ? await sharp(img).rotate(deg).png().toBuffer() : img;
      const form=new FormData();form.append('image',new Blob([rotated],{type:'image/png'}),'guides.png');
      const response=await fetch(`http://127.0.0.1:${port}/api/orient`,{method:'POST',body:form});
      const answer=await response.json();
      if(numGuides===3) { assert.equal(response.status,200,JSON.stringify(answer)); assert.equal(answer.rotation,(360-deg)%360); }
      else assert.equal(response.status,422,'four guides must be rejected');
    }
  }
  console.log('PASS: orientation corrects all quarter-turns; four-guide inputs are rejected.');
  // Yellow tile template matching and cell placement on a known grid.
  for (const deg of [0,90,180,270]) {
    const src=await readFile(__dirname+'/test/weights.png');
    const bytes=deg ? await sharp(src).rotate(deg).png().toBuffer() : src;
    const form=new FormData(); form.append('image',new Blob([bytes],{type:'image/png'}),'weights.png');
    const response=await fetch(`http://127.0.0.1:${port}/api/recognize`,{method:'POST',body:form});
    const grid=await response.json(); assert.equal(response.status,200,JSON.stringify(grid));
    assert.equal(grid.nCols,12); assert.equal(grid.nRows,9);
    assert.equal(grid.weightedDetected,4);
    for (const [r,c,value] of [[1,3,5],[3,6,3],[6,8,8],[7,2,9]]) assert.equal(grid.costs[r*12+c],value);
  }
  console.log('PASS: four yellow weights and positions recognized after each quarter-turn.');
  // Three real guide-marked photographs, each rotated through all quarter turns.
  const wallCells=[[3,3],[3,18],[3,20],[4,3],[4,10],[6,12],[7,5],[7,16],[7,19],[8,8],[9,13],[10,6],[10,12],[11,15],[12,9],[13,9],[13,10],[13,11],[14,3],[14,14],[16,18]].map(([r,c])=>(r-1)*20+c-1);
  const weightCells=[[2,4,5],[3,11,3],[6,8,1],[9,10,8],[9,19,2],[12,10,4],[13,7,6],[13,15,9],[15,5,9],[15,17,7]];
  for(const file of ['guided-photo-1.jpg','guided-photo-2.jpg','guided-photo-3.jpg','guided-photo-4.jpg']) {
    const source=await readFile(__dirname+'/test/'+file);
    for(const deg of [0,90,180,270]) {
      const bytes=deg ? await sharp(source).rotate(deg).jpeg().toBuffer() : source;
      const form=new FormData(); form.append('image',new Blob([bytes],{type:'image/jpeg'}),file);
      const response=await fetch(`http://127.0.0.1:${port}/api/recognize`,{method:'POST',body:form});
      const grid=await response.json(); const label=file+' rotation '+deg;
      assert.equal(response.status,200,label+': '+JSON.stringify(grid));
      assert.equal(grid.nCols,20,label); assert.equal(grid.nRows,17,label);
      assert.equal(grid.startIdx,258,label); assert.equal(grid.goalIdx,142,label);
      assert.deepEqual(grid.kinds.map((v,i)=>v==='wall'?i:-1).filter(i=>i>=0),wallCells,label+' walls');
      assert.equal(grid.weightedDetected,10,label+' weight count');
      for(const [r,c,value] of weightCells) assert.equal(grid.costs[(r-1)*20+c-1],value,label+' weight '+r+','+c);
    }
  }
  console.log('PASS: four photographed grids and all quarter-turns match dimensions, markers, walls and yellow weights.');
  // Different board: pale yellow tiles, cropped-looking lower guides and a
  // bottom border just beyond the former fixed snapping range.
  const mixedSource=await readFile(__dirname+'/test/guided-photo-5.jpg');
  const mixedWalls=[44,83,92,103,116,119,123,141,147,150,184,186,207,215,232,250,257,273,303,327];
  const mixedWeights=[[89,1],[114,8],[126,5],[144,6],[167,2],[192,3],[264,6],[271,7],[277,4],[307,9]];
  for(const deg of [0,90,180,270]) {
    const bytes=deg?await sharp(mixedSource).rotate(deg).jpeg().toBuffer():mixedSource;
    const form=new FormData(); form.append('image',new Blob([bytes],{type:'image/jpeg'}),'guided-photo-5.jpg');
    const response=await fetch(`http://127.0.0.1:${port}/api/recognize`,{method:'POST',body:form});
    const grid=await response.json();assert.equal(response.status,200,JSON.stringify(grid));
    assert.equal(grid.nCols,20);assert.equal(grid.nRows,17);
    assert.equal(grid.startIdx,140);assert.equal(grid.goalIdx,278);
    assert.deepEqual(grid.kinds.map((v,i)=>v==='wall'?i:-1).filter(i=>i>=0),mixedWalls,'new photo walls rotation '+deg);
    assert.equal(grid.weightedDetected,10);
    for(const [i,cost] of mixedWeights) assert.equal(grid.costs[i],cost,'new photo weight '+i+' rotation '+deg);
  }
  console.log('PASS: pale yellow weights and bottom-row walls in the new photo after all quarter-turns.');
  const bad = new FormData();bad.append('image',new Blob(['not an image'],{type:'image/png'}),'bad.png');
  const br=await fetch(`http://127.0.0.1:${port}/api/recognize`,{method:'POST',body:bad});
  assert.equal(br.status,422);
  console.log('PASS: server detects every cell in four known grids, including edge blocks, and rejects an invalid file.');
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>child.kill());
