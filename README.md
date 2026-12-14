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

Fastest-lap records and player XP / achievements (`First Race`, `First Win`, `Podium Finish`, `No Crashes`, `Gift Collector`) are saved per player in `data/`.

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
- **Space**: use held power-up item (`Candy Rocket`, `Snowball`, `Santa's Shield`, `Jingle Boost`)
- **C**: cycle camera angle
- **R**: reset to last checkpoint (when stuck or going the wrong way for > 4s)
- **F3**: toggle network/render debug overlay (FPS, ping, snapshot Hz, packet bytes, server tick ms, draw calls)
- Phones get on-screen touch buttons including an **Item** button.

## Lobby Options & Extras
- **Collisions**: `Full`, `Light`, or `Off` (2-second ghost mode at race start and after track resets).
- **Obstacles**: `Few`, `Many`, or `Off` (`Snow pile`, `Gift box`, `Ice patch`, `Snowman`, `Candy cones`).
- **Weather**: `Default`, `Light snow`, `Blizzard`, or `Aurora night`.
- **Items**: On / Off toggle for random Item Boxes and Boost Pads.
- **Santa Podium Ceremony**: Animated 3rd -> 2nd -> 1st trophy & gift reveal with fireworks, confetti, **Save photo**, and **Skip** button, plus Spectator camera for finished racers and quick chat emotes (`Merry Christmas!`, `GG!`, `Oops!`).

## Render / Network Optimization
- WebSocket-only transport (`transports: ['websocket']`, `perMessageDeflate: false`) with `/health` cold-start probe, `"Waking up the server…"` banner, ping indicator, and quantized ~1 KB 20 Hz snapshots.
- Zero-allocation server race loop (`< 0.3 ms` average tick with 18 cars) and pooled HUD/Three.js instanced rendering.

## Settings for the server owner
Environment variables: `PORT` (3000), `ALLOW_BOTS=0` to require real players, `DATA_DIR` for records/XP, `RECONNECT_MS` (30000).

## Testing
Run the full automated suite (track geometry validation, collision & stress tests, feature/item/podium tests, 150 ms latency + 3% packet-loss race, and 18-player 3-map races):

    npm install
    npm test
