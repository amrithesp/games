# Christmas Grand Prix

A browser 3D snow-racing game for 6 to 18 online players, with three circuits, road obstacles, item power-ups, physics collisions, and a Santa Podium finish ceremony.

## Play on Windows
1. Install **Node.js LTS** from https://nodejs.org (once).
2. Unzip this folder.
3. Double-click `start-windows.bat`. The first run needs internet to download libraries.
4. The game opens at http://localhost:3000. Keep the black window open while playing.

Or in PowerShell, inside this folder:

    npm install
    npm start

(Mac / Linux use the same two commands.) A "SQLite is an experimental feature" warning is harmless.

## Try it alone
Play multiplayer, Create room, choose a circuit, **Add practice bots**, Start race.

## Circuits (3 maps)
The host selects the circuit in the waiting lobby:
- **Snowy Village** (Easy / Balanced): Cosy night village with glowing cottages, fairy-light garlands, and a giant Christmas tree landmark.
- **Alpine Ice Pass** (Medium / Hard): Mountain road with sweeping curves, two tight hairpins, low-grip **ice patches**, aurora sky, frozen lake, and heavier snowfall.
- **North Pole Factory** (Fast / Technical): Wide fast straight, technical S-bend chicane, candy-cane arches, giant gift boxes, and glowing elf workshops at dusk.

Fastest-lap records and player XP / achievements (`First Race`, `First Win`, `Podium Finish`, `No Crashes`, `Gift Collector`, `Sharpshooter`, `Untouchable`) are saved per player in `data/`.

## Vehicles (8 cars)
- **Red Sleigh GT**: Balanced all-rounder.
- **Comet**: High top speed, wider turns.
- **Elf Sprint**: Quick off the line, light frame.
- **Blizzard 4x4**: Heavyweight, wins snow & bumps.
- **Reindeer Rocket**: Highest top speed, wide turns, light frame.
- **Gingerbread Buggy**: Great grip and acceleration, modest top speed.
- **Snowmobile Express**: No off-road deep-snow penalty, slightly slower on road.
- **Santa's Monster Sled**: Heavy tank that wins bumps and shrugs off road obstacles.

## Controls
- **W / Up**: accelerate
- **S / Down**: brake and reverse
- **A / D** or **Left / Right**: steer (hold a sharp turn at speed to charge **Drift Boost**, release to boost!)
- **Space**: use held power-up (slot-machine roulette chooses from 10 powers based on race position luck)
- **Hold B** or **Shift**: look back & fire attack powers rearwards (`Candy Rocket`, `Triple Snowballs`, `Cocoa Slick`, `Jingle Bomb`)
- **C**: cycle camera angle
- **R**: reset to last checkpoint (when stuck or going the wrong way for > 4s)
- **F3**: toggle network/render debug overlay (FPS, ping, snapshot Hz, packet bytes, server tick ms, draw calls)
- Phones get on-screen touch buttons including **Power** (swipe down on Power to fire rearwards) and **Rear** buttons.

## Powers & Tuning (`shared/powers.js`)
The host selects **Powers: Off / Normal / Chaos** in the waiting lobby (`Chaos` adds extra box rows, 2.8 s respawns, and stronger effects). Collecting 10 floating **Candy Coins** on a lap grants a combo top-speed bonus (`+2.6 m/s`).
1. **Candy Rocket**: fast straight shot (forward or rear); spins out & slows target by 50% for 1.2 s.
2. **Homing Snowflake**: locks onto the car ahead, curves toward it (5 s or wall), and freezes it for 1.5 s.
3. **Triple Snowballs**: 3-ball spread (forward or rear); 0.6 s short slow per hit.
4. **Cocoa Slick**: steaming cocoa puddle behind you (stays 12 s); causes spin & grip loss for 1 s.
5. **Jingle Bomb**: arms after 1 s, explodes on proximity (or 15 s), blasting nearby cars sideways.
6. **Blizzard Blast** *(back 3 only)*: freezing shockwave slowing every car ahead within 60 units for 1.5 s.
7. **Santa's Shield**: Fresnel energy bubble absorbing one attack hit or lasting 8 s.
8. **Reindeer Boost**: 2.5 s speed & acceleration surge (`+13 m/s`).
9. **Sleigh Bells**: dazzling flash blinding up to 3 cars ahead for 2 s (steering remains active).
10. **Magic Teleport** *(back half only)*: swaps cleanly onto a safe spot with the car ahead.

All durations, multipliers, stun invulnerability (`invulnMs: 1500`), leader anti-grief cap (`maxLeaderHitsInRow: 2`), projectile caps (`maxProjectiles: 40`), and position weights live in `POWERS` inside `shared/powers.js`.

## Lobby Options & Extras
- **Collisions**: `Full`, `Light`, or `Off` (2-second ghost mode at race start and after track resets; tuning in `COLLISION` inside `shared/physics.js`).
- **Obstacles**: `Few`, `Many`, or `Off` (`Snow pile`, `Gift box`, `Ice patch`, `Snowman`, `Candy cones`).
- **Weather**: `Default`, `Light snow`, `Blizzard`, or `Aurora night`.
- **Powers**: `Off`, `Normal`, or `Chaos` (power boxes, projectiles, hazards, and candy coins).
- **Santa Podium Ceremony**: Animated 3rd -> 2nd -> 1st trophy & gift reveal with fireworks, confetti, **Save photo**, and **Skip** button, plus Spectator camera for finished racers and quick chat emotes (`Merry Christmas!`, `GG!`, `Oops!`).

## Render / Network Optimization & Hosting Guide
### Recommended Render Setup
- **Region**: Set `region:` in `render.yaml` closest to most players in your room:
  - **India / Asia**: `singapore`
  - **Europe**: `frankfurt`
  - **US West / East**: `oregon` or `ohio`
  - Physical distance is the biggest part of ping; keep players in the same room near the same region.
- **Plan**: Render's **Free** plan sleeps after 15 minutes of inactivity (causing a 30–60 s cold start) and runs on shared CPU (causing occasional tick spikes). Use **Starter** (`plan: starter`) or higher for smooth, always-on multiplayer races.
- **Single Instance Only**: Socket.IO rooms live in server memory. Keep **exactly 1 instance** (do not enable horizontal scaling/autoscaling across multiple instances).
- **Cold-Start / Keep-Alive**: `render.yaml` sets `healthCheckPath: /health`. On a Free plan, an external uptime pinger hitting `GET /health` every 5–10 minutes can reduce sleep frequency (within Render's usage limits), and clients show a `"Waking up the server…"` notice during cold starts.

### Network & Loop Architecture
- **WebSocket-First + TCP_NODELAY**: Clients connect directly with `transports: ['websocket']` (`upgrade: false`, safe polling fallback only after 2 failed tries), `perMessageDeflate: false`, and `setNoDelay(true)` on TCP sockets.
- **Static Compression**: `server/server.js` serves static `.js/.css/.html` with Brotli/Gzip and cache headers while keeping Socket.IO game frames uncompressed for low CPU/latency.
- **Binary Snapshots & Interest Management**: `shared/snapshotCodec.js` packs snapshots into binary `ArrayBuffer` frames (`~332 B` for 18 cars: full 1/20-unit detail for the nearest 8 cars, compact 1/10-unit detail for distant cars) sent via `volatile` emit at adaptive `15 / 20 / 30 Hz`.
- **Client Prediction & Jitter Buffer**: `client/js/net.js` runs unacknowledged input replay reconciliation, median-5 `ClockSync`, adaptive jitter-buffered interpolation with 150 ms capped extrapolation, and automatic low-bandwidth mode (`15 Hz`) if RTT stays `> 200 ms` for 5 s.
- **High-Resolution Server Loop**: `server/raceManager.js` uses `hrtime.bigint()` + `setTimeout`/`setImmediate` with capped catch-up ticks and zero per-tick allocations.

## Settings for the server owner
Environment variables: `PORT` (3000), `ALLOW_BOTS=0` to require real players, `DATA_DIR` for records/XP, `RECONNECT_MS` (30000), `STATS_SECRET` (protects `GET /stats`), `CORS_ORIGIN` (comma-separated allowed origins).

## Testing & Benchmarking
Run the full automated suite (track geometry validation, collision & stress tests, binary codec & ClockSync tests, 150 ms latency + 3% packet-loss race, and 18-player 3-map races):

    npm install
    npm test

Run the 18-client simulated latency/jitter/loss network benchmark:

    node tools/netbench.js
