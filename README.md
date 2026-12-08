# Friends Card Table — Cloudflare edition

This edition uses:
- Cloudflare Workers for the website and API
- One SQLite-backed Durable Object per private room
- Hibernatable WebSockets for live multiplayer communication
- Durable Object storage to preserve room state across idle hibernation and runtime eviction

## Deploy with the Cloudflare dashboard (no command line required)

### 1. Download and extract
Download the ZIP and extract it on your computer.

### 2. Put the files in GitHub
Cloudflare's easiest no-terminal deployment path is its Git integration.

1. Sign in to https://github.com (create a free account if needed).
2. Create a new repository named `friends-card-table`.
3. Open the new repository and choose **Add file → Upload files**.
4. Upload the *contents* of the extracted folder, keeping the `src` and `public` folders and the `package.json` and `wrangler.jsonc` files at the repository root.
5. Commit the files to the `main` branch.

### 3. Connect GitHub to Cloudflare
1. Open https://dash.cloudflare.com/
2. Go to **Workers & Pages**.
3. Choose **Create application** and select the GitHub option.
4. Authorize Cloudflare to access the `friends-card-table` repository.
5. Select that repository and continue.
6. Use the Worker name `friends-card-table` (it matches `wrangler.jsonc`).
7. If asked for a build command, leave it blank. Use `npx wrangler deploy` as the deploy command if Cloudflare does not fill it automatically.
8. Select **Save and Deploy**.

Cloudflare should deploy the Worker and show a `*.workers.dev` URL. Open it to use the game.

## Game rules currently implemented

- 3 players: one full 52-card deck plus 26 randomly selected cards from a second deck, and 2 printed jokers.
- 4–5 players: two full decks plus 2 printed jokers.
- The deck is shuffled before dealing 13 cards to each player.
- One common card joker is selected from the remaining regular cards when the first player confirms a pure set.
- The card-joker rank is only shown to a player after that player confirms their own pure set.
- If the player confirms before ever picking a card, their joker view unlocks immediately.
- If the player confirms after picking, they must discard before their joker view unlocks.
- Players can arrange their own triplets before confirming a pure set. These arrangements are private.
- Printed jokers are wild. The common card-joker rank becomes wild for a player only after their own unlock.
- A confirmed pure set is locked.
- A player wins after discarding the card they just picked, if their remaining 13 cards are the locked pure set plus three valid triplets.
- When the draw pile is empty, the discard pile is shuffled back in while preserving the top discard.
- Room state is saved in Durable Object storage. A browser can reconnect using its room-specific token stored in localStorage.

## Important notes

- This is an early playable build and should be tested with your group before relying on it for important games.
- A player's reconnect token is stored in that browser's localStorage. Reconnect from the same browser/device. Clearing browser storage or switching devices loses that token.
- The game room remains stored after players disconnect; there is no room cleanup/expiry feature in this starter.
- The current rules assume 2 printed jokers total for all supported player counts.
- Cloudflare's Free plan has usage limits. Check the current Workers and Durable Objects limits in Cloudflare's documentation. Free hosting is not a zero-downtime guarantee.
- Do not enable paid billing or add a paid Workers plan unless you choose to.

## Files
- `src/index.js`: Worker routes and Durable Object game logic
- `public/index.html`: game page
- `public/style.css`: styling
- `public/app.js`: browser game client
- `wrangler.jsonc`: Cloudflare Worker, assets, Durable Object binding and SQLite migration
