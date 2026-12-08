'use strict';
// A separate thread keeps the website responsive while a photo is analyzed.
const { parentPort, workerData } = require('node:worker_threads');
const sharp = require('sharp');
const { readGrid, detectWarped } = require('./grid-reader.cjs');
const { yellowTiles, readWeights } = require('./weights.cjs');
const { detectOrientation } = require('./orientation.cjs');
sharp.concurrency(1);
(async () => {
  const input = Buffer.from(workerData.image);
  const pipeline = sharp(input, { failOn: 'error', limitInputPixels: 30000000, animated: false });
  const meta = await pipeline.metadata();
  if (!['jpeg', 'png', 'webp'].includes(meta.format)) {
    return parentPort.postMessage({ok:false, error:'Please use a JPG, PNG or WebP image.'});
  }
  if (workerData.mode === 'orient') {
    const result = await detectOrientation(input);
    if (!result) return parentPort.postMessage({ok:false,error:'Could not confidently find the three hollow corner markers. Keep all three visible and try a clearer, evenly lit photo.'});
    // Apply EXIF orientation before the independent quarter-turn correction.
    const normalized = await sharp(input, {limitInputPixels:30000000}).rotate().toBuffer();
    let image = sharp(normalized);
    if (result.rotation) image = image.rotate(result.rotation);
    const corrected = await image.jpeg({quality:90}).toBuffer();
    return parentPort.postMessage({ok:true, rotation:result.rotation, image:corrected.toString('base64')});
  }
  // Decode and respect camera EXIF orientation before processing.
  async function decode(bytes) {
    return sharp(bytes, {failOn:'error',limitInputPixels:30000000}).rotate()
      .resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true})
      .flatten({background:'#ffffff'}).toColourspace('srgb').ensureAlpha().raw().toBuffer({resolveWithObject:true});
  }
  let image=await decode(input), pixels=new Uint8ClampedArray(image.data);
  let boxes=yellowTiles(pixels,image.info.width,image.info.height);
  let orientation=null;
  if(boxes.length) {
    orientation=await detectOrientation(input);
  }
  if(boxes.length>=4 && !orientation)
    return parentPort.postMessage({ok:false,error:'Yellow cost tiles found, but the three orientation guides could not be read. Try a clearer photo.'});
  const weighted=boxes.length>0 && !!orientation;
  if(weighted) {
    if(orientation.rotation) {
      const normal=await sharp(input,{limitInputPixels:30000000}).rotate().toBuffer();
      const rotated=await sharp(normal).rotate(orientation.rotation).toBuffer();
      image=await decode(rotated);pixels=new Uint8ClampedArray(image.data);
      orientation=await detectOrientation(rotated);
    }
  }
  let result;
  const warnings=[];
  if(weighted && orientation) {
    const {guidedGrid}=require('./guide-reader.cjs');
    result=guidedGrid(pixels,image.info.width,image.info.height,orientation);
  }
  if(!result) result=readGrid(pixels,image.info.width,image.info.height);
  if(weighted && (!result || !result.ok || !result.quad)) {
    // Best-effort lattice fallback; unlike the normal reader this is allowed
    // to be uncertain. Always warn and let the user inspect and edit the map.
    const candidate=detectWarped(pixels,image.info.width,image.info.height);
    if(candidate && candidate.ok && candidate.quad && candidate.quality>=.4 &&
       !candidate.startGuessed && !candidate.goalGuessed) {
      result=candidate;
      warnings.push('Grid size and placement are uncertain; verify every row, column and block.');
    }
  }
  if (!result || !result.ok) return parentPort.postMessage({ok:false, error: result && result.error || 'Could not detect a grid.'});
  if (result.startGuessed || result.goalGuessed)
    return parentPort.postMessage({ok:false, error:'Could not reliably find both the blue start and red goal. Make them clear and try again.'});
  let costs=new Array(result.nCols*result.nRows).fill(1), detected=[];
  if(weighted){
    const read=readWeights(pixels,image.info.width,image.info.height,result);
    costs=read.costs;detected=read.detected;warnings.push(...read.warnings);
    if(!detected.length)warnings.push('No yellow numbers could be read; enter costs manually.');
    warnings.unshift('Experimental reading: all yellow numbers, positions and blocks must be checked.');
  }
  parentPort.postMessage({ok:true, nCols:result.nCols, nRows:result.nRows, kinds:result.kinds, startIdx:result.startIdx, goalIdx:result.goalIdx, costs, weightedDetected:detected.length, warnings});
})().catch(() => parentPort.postMessage({ok:false, error:'Could not decode or process that image. Use a clear JPG, PNG or WebP under 12 MB.'}));
