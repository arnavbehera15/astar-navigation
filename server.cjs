'use strict';
const express = require('express');
const multer = require('multer');
const path = require('node:path');
const {Worker} = require('node:worker_threads');
const app = express();
app.disable('x-powered-by');
const upload = multer({storage:multer.memoryStorage(), limits:{fileSize:12*1024*1024, files:1, fields:0, parts:2}}).single('image');
let active = false;
app.get('/health', (_req,res) => res.json({ok:true}));
function imageRequest(mode) { return (req,res) => {
  res.set('Cache-Control','no-store');
  if (active) return res.status(429).json({ok:false,error:'The server is processing another image. Please wait and try again.'});
  active = true;
  let finished = false, worker, timer;
  const finish = (status, body) => {
    if (finished) return; finished = true; active = false;
    clearTimeout(timer); if (worker) worker.terminate().catch(()=>{});
    if (!res.headersSent && !res.destroyed) res.status(status).json(body);
  };
  req.on('aborted', () => finish(400,{ok:false,error:'Upload cancelled.'}));
  timer = setTimeout(() => finish(503,{ok:false,error:'Upload or recognition took too long. Try a smaller image.'}), 115000);
  upload(req,res,err => {
    if (finished) return;
    if (err) return finish(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400,{ok:false,error:err.code === 'LIMIT_FILE_SIZE' ? 'Image is too large. Use a photo under 12 MB.' : 'Invalid upload. Choose one image.'});
    if (!req.file || !req.file.buffer.length) return finish(400,{ok:false,error:'Choose an image first.'});
    worker = new Worker(path.join(__dirname,'worker.cjs'), {workerData:{image:req.file.buffer, mode}});
    worker.once('message', result => finish(result.ok ? 200 : 422, result));
    worker.once('error', () => finish(500,{ok:false,error:'The recognition server had a problem. Please try again.'}));
    worker.once('exit', code => { if (!finished) finish(500,{ok:false,error:'The recognition process stopped. Try a smaller image.'}); });
  });
}; }
app.post('/api/recognize', imageRequest('recognize'));
app.post('/api/orient', imageRequest('orient'));
app.use(express.static(path.join(__dirname,'public'), {index:'index.html'}));
app.use((_req,res) => res.status(404).send('Not found'));
const port = Number(process.env.PORT) || 3000;
app.listen(port,'0.0.0.0',() => console.log(`Grid Path Finder listening on port ${port}`));
