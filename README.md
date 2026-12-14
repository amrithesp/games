# Christmas Grand Prix

A browser 3D snow-racing game for 6 to 18 online players.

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
Play multiplayer, Create room, **Add practice bots**, Start race.

## Play with friends on the same Wi-Fi
The server window prints a `Same Wi-Fi:` address such as `http://192.168.1.20:3000`.
Friends open that address, then enter your room code. If Windows asks about the firewall, allow Node.js
on private networks.

## Play over the internet
`localhost` only works on your own computer, so the game must be hosted. With Render:
1. Put this folder in a GitHub repository.
2. On https://render.com choose New, Web Service, and select the repository.
3. Build command `npm install --omit=dev`, start command `npm start`.
4. Share the https address Render gives you.

Check Render's current plans. Free services may sleep when idle and do not keep saved records.
Any VPS with Node 22 also works.

## Controls
W / S or Up / Down: accelerate and brake. A / D or Left / Right: steer. C: camera.
Phones get on-screen buttons.

## Rules (enforced by the server)
- Minimum 6, maximum 18 racers. Only the host starts. Nobody joins mid-race.
- The server runs the car physics and decides laps, finish times and rankings.
  Browsers send only steering and throttle.
- After the winner finishes, others have 40 seconds.
- A dropped player keeps their seat for 30 seconds.

## Settings for the server owner
Environment variables: `PORT` (3000), `ALLOW_BOTS=0` to require real players, `DATA_DIR` for records.

## Folders
- `client/` screens and 3D graphics (Three.js)
- `server/` rooms, race rules, records
- `shared/` track, car specs and physics used by both sides
- `test/` automated rules and 18-player race check: `npm install` then `npm test`

## How this differs from the original plan
- One server serves the game and multiplayer, so there is no separate Vite step.
- A small custom arcade physics replaces Rapier, so server and browser share the same code.
- Graphics are stylised low-poly 3D generated in code, not photo-realistic models.
- Players are identified by name only; there are no accounts or passwords.
