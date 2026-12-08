# Grid Path Finder: website + recognition backend

This project contains your original A* website and a Node.js server. Uploads and camera captures are sent to **your own server**, which uses conventional pixel and grid-line algorithms. It does not use AI or require an API key. The server returns the rows, columns and cell types to the page, and the page runs A*.

**Important:** a backend is not automatically more accurate than browser code. This version carries over the improved grid reader from your app, fixes phone-image orientation with Sharp, and refuses several unreliable reads. Difficult perspective, clipped borders, faint lines, colours or marker styles can still produce mistakes. Check the imported map before using the route.

## Files

- `public/index.html` — your website and browser-side A* solver, with fonts embedded.
- `server.cjs` — serves the website and accepts `POST /api/recognize`.
- `worker.cjs` — decodes and resizes the image; runs recognition in a separate thread.
- `grid-reader.cjs` — the grid detection and cell classification algorithm, copied from your existing app.
- `package.json` and `package-lock.json` — Node.js dependencies.
- `test.cjs` and `test/` — a small automated server test and fixture.

## Try it on your computer

1. Install Node.js 20 or newer from https://nodejs.org/.
2. Extract the ZIP file. Open a terminal inside the extracted `grid-pathfinder` folder (the folder containing `package.json`).
3. Run `npm ci`.
4. Run `npm test` to test the recognition endpoint.
5. Run `npm start`.
6. Open **http://localhost:3000** in your browser. Do not open `public/index.html` directly: it needs the server.
7. Choose an image or click the camera button. Check the recognized cells; you can edit them with the map tools.

Stop the server with Ctrl+C. The camera button needs a secure context: localhost works for local testing, and a deployed HTTPS address works on a phone. Some browsers may fall back to the phone's camera picker.

## Publish on Render's free web service

1. Create accounts at https://github.com/ and https://render.com/. Check Render's current free-plan terms before publishing.
2. Extract the ZIP. On GitHub create a **new repository** (for example `grid-pathfinder`). It may be public or private.
3. Upload the contents of the extracted `grid-pathfinder` folder into the **root** of the repository, not an extra enclosing folder. `package.json`, `server.cjs`, `worker.cjs`, `grid-reader.cjs`, and the `public` and `test` folders must be visible at the top level. Do **not** upload `node_modules`.
   - On GitHub's web interface, choose **Add file → Upload files**, drag in the files and folders, then **Commit changes**. Or use GitHub Desktop / git if you prefer.
4. In Render select **New → Web Service**, connect GitHub, and select your repository. If asked, give Render permission to access it.
5. Use **Node** as the language/runtime. Leave Root Directory empty if the files are at the repository root. Set **Build Command** to `npm ci` and **Start Command** to `npm start`.
6. Select the **Free** instance type, check the displayed price, and deploy. No environment variables or API key are needed.
7. Wait until the deployment says it is live, then open its `onrender.com` HTTPS URL. Share that URL. Test with a clear image and check the resulting map. The first request after the free service sleeps may take a minute or so.

If the build fails, inspect Render's build logs and make sure `package.json` and `package-lock.json` are in the repo root. If the website opens but import fails, inspect the service logs and ensure it is deployed as a **Web Service**, not a static site. The free server can process only one image at a time; a second request gets a 'busy' message.

## How recognition works

1. The browser sends a JPG, PNG or WebP (maximum 12 MB) to `/api/recognize` on the same website.
2. The server decodes the image in memory, accounts for phone rotation, limits it to 30 megapixels and resizes the longest side to at most 1600 pixels.
3. For guided yellow-weight photos, the reader uses the three corner guides and visible rulings to estimate the grid dimensions and a perspective-aware grid, using individual horizontal rulings when a complete sequence is visible. Otherwise it tries complementary grid-line and photographed-page methods. It classifies cells using their dominant content rather than small flecks or printed numbers.
4. If the grid or start/goal is judged unreliable, the server returns an error and leaves the existing board unchanged. Otherwise it returns the grid to the website, which runs A*.

The code does not intentionally write uploaded images to disk or send them to a third-party recognition provider. Hosting infrastructure may have its own logging and privacy policies. A public endpoint can still be abused: size, pixel, processing-time and single-request limits help, but they are not a complete rate-limiting or security system. The free instance is for demos, not high-volume production. Do not use it for sensitive images without reviewing your host's policies and adding appropriate security.

If you know the grid dimensions, open “Know the grid size?” and enter the expected rows or columns before uploading. A detected mismatch is rejected rather than replacing your board. This is a check, not a forced correction; always inspect the blocks and markers too.

For best results, photograph the whole grid with a margin around all edges, as straight-on as possible, under even light. Use blue for start, red for goal, and substantially filled dark cells for blocks. JPEG, PNG and WebP are supported; convert HEIC photos if needed. Check all cells manually after importing.

## Cell costs and weighted paths

The default map starts with 10 randomly chosen traversable cells assigned a cost between 2 and 9. To change a cost, select **Cell cost**, enter a whole number from 1 to 9, and click or drag over open cells. Cost 1 is the default. The small amber number is the cost to enter that cell; the start cell has no entry charge, and the goal normally costs 1. Costs cannot be painted on walls, the start or the goal. The eraser removes both a block and any cost. **Random costs** replaces existing costs with 10 random ones (or fewer if fewer free cells exist); **Clear costs** resets all costs to 1. Imported grids use experimental yellow-number recognition when the three corner guides are present; other cells start at 1.

A* adds the cost of the cell being entered to `g`; Manhattan distance remains admissible because the minimum move cost is 1. The route is therefore lowest cost, which may mean more steps. The dashboard displays both length and total cost.

## Correcting photo orientation

Use **Correct photo orientation…** to choose a JPG, PNG or WebP with three hollow corner guides. The server looks for three large, well-separated hollow squares, identifies the shared corner and applies a 0°, 90°, 180° or 270° clockwise turn. The fourth corner should be blank. A corrected preview and download link appear separately; the board is not imported automatically. Check the preview carefully—patterned backgrounds, glare, small or hidden markers can still fool the detector. If no reliable marker trio is found, it reports an error. This corrects quarter-turn orientation only, not perspective or arbitrary camera tilt.

## Experimental yellow weight recognition

The backend estimates the grid using the corner guides and ruling lines where possible, looks for yellow regions, identifies 1–9 using hand-coded image segmentation and digit templates (not an AI service), and maps each tile center onto the detected grid. If the image has orientation guides, it first applies the detected quarter-turn. The website imports these as cell costs and uses them in A*.

**Always check and correct the entire imported map.** This is best-effort: yellow objects in the background, handwritten fonts, skewed tiles, uneven lighting and inaccurate grid geometry can produce missing, extra or wrong costs and walls. If the normal reader fails, the experimental fallback may import an inaccurate grid. The app shows a warning when that happens. Use the optional expected row/column fields to reject a count that does not match, then use Cell cost and the map tools to fix individual cells. No confidence value is a guarantee of correctness.
