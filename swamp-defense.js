/* SAVO LEGENDS - Swamp Defense (playable prototype, Phases 1 and 2)
 *
 * Side-view defense mode inside SAVO LEGENDS, laid out after the owner's concept art: a swamp
 * cabin on stilts at the left, the Swamp Ranger on its porch, crocodiles rising out of the water
 * on the right, the SAVO LEGENDS / SWAMP DEFENSE logo, "Wave x/5", the life bar with a heart,
 * the coin counter, four item buttons and the round fire button.
 *
 * PRACTICE ONLY. This file never calls the server, never reads or writes the inventory, wallets,
 * SAVO, KLV or NFTs, and never stores anything. Coins shown in a run are score, not items.
 * Server-side progress and rewards come in Phase 3, computed and authorized by the Worker.
 *
 * All art is drawn here in code; there are no image files.
 * Public API: window.SwampDefense.open(), .close(), and .debug (used by the browser tests).
 */
(() => {
  "use strict";
  if (window.SwampDefense) return;

  // ---------------------------------------------------------------- constants
  const H = 540;                          // logical world height (the concept is 540 x 540)
  // The stage always takes the exact shape of the screen, so there are no bars: on a wide screen
  // the swamp gets wider (W grows, more water and trees on the right); on a tall phone it gets
  // taller (HH grows: more sky above and water below, the 540-high world shifted down by OFF).
  let W = 540, HH = H, OFF = 0;
  const SHORE_Y = 262;                    // far shore line; water below
  const CABIN_X = 236;                    // monsters stop and attack here (porch edge)
  const LANE_TOP = 318, LANE_BOTTOM = 420;
  const GUN = { x: 150, y: 300 };         // the ranger's shoulder (aim pivot)
  const WAVES = 5;
  const BOSS_WAVES = [5];
  const STEP = 1 / 60;

  const WEAPONS = {
    rifle:    { name: "Rifle",   rate: 0.2,  dmg: 14, speed: 1300, pellets: 1, spread: 0 },
    shotgun:  { name: "Shotgun", rate: 0.6,  dmg: 11, speed: 1150, pellets: 6, spread: 0.2 }
  };
  const GRENADE = { dmg: 80, blast: 80, flight: 0.7 };
  const ROCKET = { dmg: 150, blast: 95, speed: 720 };

  const ENEMY = {
    croc:    { name: "Swamp Croc",     hp: 34,   speed: 46, dps: 4,  value: 10,  r: 24 },
    bigcroc: { name: "Old Croc",       hp: 170,  speed: 24, dps: 9,  value: 30,  r: 34 },
    spitter: { name: "Bog Spitter",    hp: 70,   speed: 0,  dps: 0,  value: 25,  r: 24, spit: 6 },
    flyer:   { name: "Marsh Bat",      hp: 26,   speed: 70, dps: 3,  value: 15,  r: 18, air: true },
    boss:    { name: "Swamp King",     hp: 1500, speed: 12, dps: 18, value: 400, r: 62, boss: true }
  };

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rnd = (a, b) => a + Math.random() * (b - a);
  const TAU = Math.PI * 2;
  function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
  function ink(c, fill, stroke = "#1b1220", lw = 2.5) { c.fillStyle = fill; c.fill(); c.lineWidth = lw; c.strokeStyle = stroke; c.stroke(); }

  function wavePlan(n) {
    const list = [], add = (t, k) => { for (let i = 0; i < k; i++) list.push(t); };
    add("croc", 3 + 3 * n);
    add("bigcroc", n >= 2 ? n - 1 : 0);
    if (n >= 2) add("spitter", n - 1);
    if (n >= 3) add("flyer", 2 * (n - 2));
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
    if (BOSS_WAVES.includes(n)) list.push("boss");
    return { list, interval: Math.max(0.7, 1.9 - 0.22 * n), hpMul: 1 + 0.12 * (n - 1) };
  }

  // ---------------------------------------------------------------- icons (inline SVG, original)
  const ICON = {
    bottle: `<svg viewBox="0 0 48 48"><rect x="19" y="4" width="10" height="7" rx="2" fill="#8a5a2e" stroke="#1b1220" stroke-width="2"/><path d="M18 11h12v6c5 3 7 7 7 12v11a4 4 0 0 1-4 4H15a4 4 0 0 1-4-4V29c0-5 2-9 7-12z" fill="#e8952e" stroke="#1b1220" stroke-width="2.5"/><path d="M14 27h20v9H14z" fill="#f5d27a" stroke="#1b1220" stroke-width="2"/><path d="M16 19c-2 2-3 5-3 8" stroke="#ffe2a8" stroke-width="3" fill="none" stroke-linecap="round"/></svg>`,
    shells: `<svg viewBox="0 0 48 48"><g stroke="#1b1220" stroke-width="2.2"><rect x="8" y="10" width="10" height="26" rx="3" fill="#d23a3a"/><rect x="8" y="32" width="10" height="7" fill="#f3c96b"/><rect x="19" y="8" width="10" height="26" rx="3" fill="#d23a3a"/><rect x="19" y="30" width="10" height="7" fill="#f3c96b"/><rect x="30" y="12" width="10" height="26" rx="3" fill="#d23a3a"/><rect x="30" y="34" width="10" height="7" fill="#f3c96b"/></g></svg>`,
    grenade: `<svg viewBox="0 0 48 48"><rect x="20" y="4" width="10" height="7" rx="2" fill="#6b6f78" stroke="#1b1220" stroke-width="2"/><path d="M30 8c6 0 9 3 9 7" stroke="#c9ccd3" stroke-width="3" fill="none"/><ellipse cx="24" cy="28" rx="14" ry="16" fill="#4f8a2e" stroke="#1b1220" stroke-width="2.5"/><path d="M11 24h26M11 32h26M24 12v32" stroke="#2f5a1a" stroke-width="2.5"/><path d="M15 20c1-3 3-5 6-6" stroke="#9fd06a" stroke-width="3" fill="none" stroke-linecap="round"/></svg>`,
    rocket: `<svg viewBox="0 0 48 48"><g transform="rotate(45 24 24)"><path d="M24 3c6 6 8 14 8 22v10H16V25c0-8 2-16 8-22z" fill="#e8ecf2" stroke="#1b1220" stroke-width="2.5"/><path d="M24 3c3 3 5 7 6 11H18c1-4 3-8 6-11z" fill="#d23a3a" stroke="#1b1220" stroke-width="2"/><path d="M16 29l-6 8h6zM32 29l6 8h-6z" fill="#d23a3a" stroke="#1b1220" stroke-width="2"/><path d="M19 35h10l-2 8h-6z" fill="#ffb347" stroke="#1b1220" stroke-width="2"/></g></svg>`,
    shield: `<svg viewBox="0 0 48 48"><path d="M24 4l16 6v12c0 11-7 19-16 22C15 41 8 33 8 22V10z" fill="#2f6fd6" stroke="#1b1220" stroke-width="2.5"/><path d="M24 9l11 4v9c0 8-5 14-11 16z" fill="#5fa8ff"/><path d="M24 9v29" stroke="#1b1220" stroke-width="1.5" opacity=".4"/></svg>`,
    aim: `<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="20" fill="none" stroke="#fff" stroke-width="4"/><circle cx="32" cy="32" r="4" fill="#fff"/><path d="M32 6v14M32 44v14M6 32h14M44 32h14" stroke="#fff" stroke-width="4" stroke-linecap="round"/></svg>`,
    coin: `<svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="13" fill="#ffd23a" stroke="#a8741a" stroke-width="2.5"/><circle cx="16" cy="16" r="9" fill="none" stroke="#e0a400" stroke-width="2"/><text x="16" y="21.5" text-anchor="middle" font-size="14" font-weight="900" fill="#a86a00" font-family="system-ui,sans-serif">S</text></svg>`,
    heart: `<svg viewBox="0 0 32 32"><path d="M16 28S3 20 3 11a7 7 0 0 1 13-4 7 7 0 0 1 13 4c0 9-13 17-13 17z" fill="#ff3b4e" stroke="#7a0f1e" stroke-width="2"/><path d="M8 10a4 4 0 0 1 4-3" stroke="#ffb0b8" stroke-width="2.5" fill="none" stroke-linecap="round"/></svg>`,
    gem: `<svg viewBox="0 0 24 24"><path d="M12 2l7 8-7 12-7-12z" fill="#b06cff" stroke="#3a1f6e" stroke-width="1.5"/><path d="M12 2l3 8h-6z" fill="#e3c9ff"/></svg>`
  };

  const CSS = `
#sdRoot{position:fixed;inset:0;z-index:2000;background:linear-gradient(#0d2238 50%,#0f2a36 50%);display:flex;align-items:center;justify-content:center;touch-action:none;user-select:none;-webkit-user-select:none;font-family:"Lilita One","Baloo 2",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
#sdRoot.hidden{display:none}
#sdStage{position:relative;width:540px;height:540px;transform-origin:center center;flex:none}
#sdCanvas{position:absolute;inset:0;width:100%;height:100%;display:block;cursor:crosshair}
.sdHud{position:absolute;inset:0;pointer-events:none}
.sdHud>*{pointer-events:auto}
.sdLogo{position:absolute;left:12px;top:6px;width:196px;pointer-events:none;text-align:center}
.sdLogo .l1,.sdLogo .l2{display:block;font-weight:900;font-size:40px;line-height:.92;letter-spacing:1px;color:#ffd23a;background:linear-gradient(#fff3a6 10%,#ffd23a 45%,#e08a00 80%);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;-webkit-text-stroke:2.5px #3a1a08;filter:drop-shadow(0 3px 0 #2a1004)}
.sdLogo .l2{font-size:42px}
.sdLogo .gems{position:absolute;left:4px;right:4px;top:36px;display:flex;justify-content:space-between}
.sdLogo .gems i{width:20px;height:20px;display:block}
.sdRibbon{position:relative;display:inline-block;margin-top:4px;padding:4px 16px;background:linear-gradient(#a0662e,#6b3c16);border:2.5px solid #2a1004;border-radius:6px;color:#fff;font-weight:900;font-size:17px;letter-spacing:.5px;text-shadow:0 2px 0 #2a1004;box-shadow:inset 0 2px 0 rgba(255,220,160,.5)}
.sdRibbon::before,.sdRibbon::after{content:"";position:absolute;top:6px;width:14px;height:22px;background:#5a2f10;border:2.5px solid #2a1004;z-index:-1}
.sdRibbon::before{left:-12px;clip-path:polygon(0 0,100% 0,100% 100%,0 100%,40% 50%)}
.sdRibbon::after{right:-12px;clip-path:polygon(0 0,100% 0,60% 50%,100% 100%,0 100%)}
.sdWave{position:absolute;left:236px;top:12px;width:124px;height:34px;border-radius:17px;background:rgba(12,8,18,.82);border:2px solid rgba(255,255,255,.12);color:#fff;font-weight:900;font-size:20px;display:flex;align-items:center;justify-content:center}
.sdLife{position:absolute;left:254px;top:56px;width:106px}
.sdLifeBar{position:relative;height:16px;margin-left:16px;border-radius:9px;background:#2a0f14;border:2.5px solid #1b1220;overflow:hidden}
.sdLifeFill{height:100%;background:linear-gradient(#8af06a,#2fb82f);transition:width .2s}
.sdLife .hi{position:absolute;left:-2px;top:-6px;width:28px;height:28px}
.sdLifeNum{display:flex;align-items:center;gap:4px;justify-content:center;margin:4px 0 0 18px;color:#fff;font-weight:900;font-size:18px;text-shadow:0 2px 0 #1b1220}
.sdLifeNum i{width:18px;height:18px;display:block}
.sdPause{position:absolute;right:16px;top:10px;width:46px;height:46px;border-radius:12px;border:2.5px solid #1b1220;background:linear-gradient(#3a3f4e,#1c1f28);display:flex;align-items:center;justify-content:center;gap:6px;box-shadow:0 3px 0 rgba(0,0,0,.5)}
.sdPause i{width:7px;height:20px;background:#fff;border-radius:2px;display:block}
.sdCoins{position:absolute;right:16px;top:64px;height:32px;min-width:112px;border-radius:16px;background:rgba(12,8,18,.82);border:2px solid rgba(255,255,255,.12);display:flex;align-items:center;gap:6px;padding:0 12px 0 4px;color:#fff;font-weight:900;font-size:19px}
.sdCoins i{width:28px;height:28px;display:block}
.sdItems{position:absolute;left:12px;bottom:14px;display:flex;gap:9px}
.sdItem{position:relative;width:62px;height:62px;border-radius:13px;border:2.5px solid #1b1220;background:linear-gradient(#5a5f70,#2c2f3a);box-shadow:inset 0 2px 0 rgba(255,255,255,.25),0 3px 0 rgba(0,0,0,.5);padding:6px;touch-action:manipulation}
.sdItem svg{width:100%;height:100%;display:block}
.sdItem b{position:absolute;right:4px;bottom:1px;color:#fff;font-weight:900;font-size:18px;text-shadow:-2px 0 #1b1220,2px 0 #1b1220,0 2px #1b1220,0 -2px #1b1220}
.sdItem.on{background:linear-gradient(#ffcf5a,#d88400);box-shadow:inset 0 2px 0 rgba(255,255,255,.4),0 0 14px rgba(255,200,80,.8)}
.sdItem[disabled]{filter:grayscale(1) brightness(.6)}
.sdItem .cd[hidden]{display:none}
.sdItem .cd{position:absolute;inset:0;border-radius:11px;background:rgba(0,0,0,.55);color:#fff;font-weight:900;font-size:16px;display:flex;align-items:center;justify-content:center}
.sdFire{position:absolute;right:14px;bottom:12px;width:86px;height:86px;border-radius:50%;border:3px solid #1b1220;background:radial-gradient(circle at 50% 40%,#5a4030,#2a1a12 70%);box-shadow:inset 0 0 0 5px #8a5a2e,inset 0 0 0 8px #2a1a12,0 4px 0 rgba(0,0,0,.5);padding:12px;touch-action:none}
.sdFire.on{background:radial-gradient(circle at 50% 40%,#d2562e,#6a1a0a 70%)}
.sdFire svg{width:100%;height:100%;display:block}
.sdBoss{position:absolute;left:236px;top:104px;width:180px;color:#fff;font-weight:900;font-size:13px;text-align:center;text-shadow:0 2px 0 #000}
.sdBoss .sdLifeBar{margin:2px 0 0;height:12px}
.sdBoss .sdLifeFill{background:linear-gradient(#ff8a5a,#d2362e)}
.sdBanner{position:absolute;left:50%;top:44%;transform:translate(-50%,-50%);color:#fff;font-weight:900;font-size:40px;text-shadow:0 4px 0 #2a1004,0 0 18px rgba(255,200,80,.7);pointer-events:none;white-space:nowrap;text-align:center}
.sdBanner small{display:block;font-size:16px;color:#ffd23a}
.sdSheet{position:absolute;inset:0;background:rgba(6,3,12,.66);display:flex;align-items:center;justify-content:center}
.sdSheet[hidden]{display:none}
.sdCard{background:linear-gradient(#5a3a1e,#2e1a0c);border:3px solid #ffd23a;border-radius:20px;padding:18px 20px;color:#fff;text-align:center;width:400px;box-shadow:0 10px 30px rgba(0,0,0,.6),inset 0 2px 0 rgba(255,220,160,.35)}
.sdCard h2{margin:0 0 4px;font-size:28px;color:#ffd23a;text-shadow:0 3px 0 #2a1004}
.sdCard p{margin:6px 0;color:#f3e2c6;font-size:14px;font-family:system-ui,sans-serif}
.sdCard .sdPractice{font-size:11px;color:#ffd23a;margin-top:10px}
.sdStats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:12px 0}
.sdStats div{background:rgba(0,0,0,.3);border-radius:12px;padding:7px 4px;font-size:11px;color:#e6d2b0;font-family:system-ui,sans-serif}
.sdStats b{display:block;font-size:21px;color:#fff;font-family:inherit}
.sdRow{display:flex;gap:10px;justify-content:center;margin-top:10px}
.sdCardBtn{height:46px;min-width:112px;border-radius:14px;border:2.5px solid #1b1220;background:linear-gradient(#5a5f70,#2c2f3a);color:#fff;font-weight:900;font-size:17px;box-shadow:0 3px 0 rgba(0,0,0,.5);font-family:inherit}
.sdCardBtn.go{background:linear-gradient(#8af06a,#2fa82f);color:#10320a}
.sdHelp{font-size:12.5px;color:#f3e2c6;margin:8px 0 0;line-height:1.5;text-align:left;font-family:system-ui,sans-serif}
@media (prefers-reduced-motion:reduce){.sdLifeFill{transition:none}}
`;

  function html() {
    return `<div id="sdStage">
<canvas id="sdCanvas" width="540" height="540" aria-label="Swamp Defense game area"></canvas>
<div class="sdHud">
  <div class="sdLogo" aria-label="SAVO LEGENDS Swamp Defense"><span class="l1">SAVO</span><span class="l2">LEGENDS</span><span class="gems"><i>${ICON.gem}</i><i>${ICON.gem}</i></span><span class="sdRibbon">SWAMP DEFENSE</span></div>
  <div class="sdWave" id="sdWave">Wave 1/${WAVES}</div>
  <div class="sdLife"><div class="sdLifeBar"><div class="sdLifeFill" id="sdHpFill"></div></div><i class="hi">${ICON.heart}</i><div class="sdLifeNum"><i>${ICON.heart}</i><span id="sdHp">100</span></div></div>
  <button type="button" class="sdPause" id="sdPause" aria-label="Pause"><i></i><i></i></button>
  <div class="sdCoins"><i>${ICON.coin}</i><span id="sdScore">0</span></div>
  <div class="sdBoss" id="sdBoss" hidden><span id="sdBossName">Swamp King</span><div class="sdLifeBar"><div class="sdLifeFill" id="sdBossFill"></div></div></div>
  <div class="sdItems">
    <button type="button" class="sdItem on" id="sdGun" aria-label="Change weapon">${ICON.bottle}<b id="sdGunN">\u221e</b></button>
    <button type="button" class="sdItem" id="sdGrenade" aria-label="Grenade">${ICON.grenade}<b id="sdGrenadeN">5</b></button>
    <button type="button" class="sdItem" id="sdRocket" aria-label="Rocket">${ICON.rocket}<b id="sdRocketN">3</b></button>
    <button type="button" class="sdItem" id="sdShield" aria-label="Shield">${ICON.shield}<b id="sdShieldN">2</b><span class="cd" id="sdShieldCd" hidden></span></button>
  </div>
  <button type="button" class="sdFire" id="sdFire" aria-label="Hold to fire">${ICON.aim}</button>
  <div class="sdBanner" id="sdBanner" hidden></div>
  <div class="sdSheet" id="sdSheet"></div>
</div></div>`;
  }

  // ---------------------------------------------------------------- state
  let root, stage, canvas, ctx, bg, raf = 0, lastT = 0, acc = 0, opened = false, speed = 1, locked = false;
  let G = null;
  const input = { down: false, x: 400, y: 360 };

  function newGame() {
    G = {
      state: "intro", time: 0, runTime: 0, wave: 0, spawnQ: [], spawnT: 0, plan: null, bannerT: 0,
      cabin: { hp: 100, max: 100, hitT: 0 }, shield: { on: 0, cd: 0, n: 2 },
      hero: { aim: 0.1, recoil: 0, fireT: 0, throwT: 0 },
      weapon: "rifle", shells: 24, grenades: 5, rockets: 3, armed: null,   // armed: "grenade" | "rocket"
      enemies: [], shots: [], goo: [], fx: [], drops: [], floats: [],
      stats: { kills: 0, bosses: 0, score: 0, shots: 0, hits: 0 },
      shake: 0, nextId: 1
    };
    updateHud();
  }

  // ---------------------------------------------------------------- waves and spawning
  function startWave(n) {
    G.wave = n; G.plan = wavePlan(n); G.spawnQ = G.plan.list.slice(); G.spawnT = 0.8;
    if (n > 1) { G.shells = Math.min(48, G.shells + 12); G.grenades = Math.min(9, G.grenades + 1); G.rockets = Math.min(6, G.rockets + 1); }
    showBanner("Wave " + n, BOSS_WAVES.includes(n) ? "The Swamp King rises!" : "Defend the cabin!", 1.8);
    G.state = "play"; updateHud();
  }
  function spawn(type) {
    const d = ENEMY[type], hpMul = G.plan ? G.plan.hpMul : 1;
    const e = { id: G.nextId++, type, hp: d.hp * hpMul, max: d.hp * hpMul, r: d.r, x: W + d.r + 10, y: rnd(LANE_TOP, LANE_BOTTOM), t: rnd(0, 3), slow: 0, hit: 0, state: "swim", rise: 0, spitT: rnd(1.2, 2.2), summonT: 6 };
    // On a wide screen monsters rise out of the water within reach instead of swimming across the
    // whole extra width, so a wave takes the same time on every phone.
    if (W > 640) e.x = d.boss ? 640 : d.air ? rnd(680, 780) : rnd(600, Math.min(W - 40, 760));
    if (d.air) { e.y = rnd(150, 230); e.baseY = e.y; }
    if (type === "spitter") { e.x = rnd(330, W - 60); e.state = "rise"; }
    if (d.boss) { e.y = 392; const b = document.getElementById("sdBoss"); if (b) b.hidden = false; }
    G.enemies.push(e);
  }

  // ---------------------------------------------------------------- attacks
  function muzzle() { const a = G.hero.aim; return { x: GUN.x + Math.cos(a) * 64, y: GUN.y + Math.sin(a) * 64 }; }
  function fire() {
    if (G.hero.fireT > 0 || (G.state !== "play" && G.state !== "between")) return;
    if (G.armed === "grenade") return throwGrenade();
    if (G.armed === "rocket") return fireRocket();
    const w = WEAPONS[G.weapon];
    if (G.weapon === "shotgun") { if (G.shells <= 0) { G.weapon = "rifle"; updateHud(); return; } G.shells -= 1; }
    G.hero.fireT = w.rate; G.hero.recoil = 1;
    const m = muzzle();
    for (let i = 0; i < w.pellets; i++) {
      const a = G.hero.aim + (w.pellets > 1 ? (i / (w.pellets - 1) - 0.5) * w.spread * 2 + rnd(-0.03, 0.03) : 0);
      G.shots.push({ kind: "bullet", x: m.x, y: m.y, vx: Math.cos(a) * w.speed, vy: Math.sin(a) * w.speed, dmg: w.dmg, life: 1, weapon: G.weapon });
      G.stats.shots += 1;
    }
    G.fx.push({ kind: "flash", x: m.x, y: m.y, t: 0, life: 0.08 });
    updateHud();
  }
  function throwGrenade() {
    if (G.grenades <= 0) { G.armed = null; updateHud(); return; }
    G.grenades -= 1; G.hero.fireT = 0.5; G.hero.throwT = 0.3;
    const T = GRENADE.flight, sx = GUN.x + 10, sy = GUN.y - 20, tx = input.x, ty = input.y, g = 900;
    G.shots.push({ kind: "grenade", x: sx, y: sy, vx: (tx - sx) / T, vy: (ty - sy) / T - 0.5 * g * T, g, t: 0, T, tx, ty, life: T + 0.05, spin: 0 });
    G.armed = null; G.stats.shots += 1; updateHud();
  }
  function fireRocket() {
    if (G.rockets <= 0) { G.armed = null; updateHud(); return; }
    G.rockets -= 1; G.hero.fireT = 0.7; G.hero.recoil = 1.6;
    const m = muzzle(), a = G.hero.aim;
    G.shots.push({ kind: "rocket", x: m.x, y: m.y, vx: Math.cos(a) * ROCKET.speed, vy: Math.sin(a) * ROCKET.speed, life: 1.4, tx: input.x, ty: input.y });
    G.armed = null; G.stats.shots += 1; G.shake = 0.15; updateHud();
  }
  function useShield() {
    if ((G.state !== "play" && G.state !== "between") || G.shield.on > 0 || G.shield.cd > 0 || G.shield.n <= 0) return;
    G.shield.n -= 1; G.shield.on = 6; G.shield.cd = 12; updateHud();
  }
  function damage(e, dmg) {
    e.hp -= dmg; e.hit = 0.12;
    G.floats.push({ x: e.x + rnd(-8, 8), y: e.y - e.r - 18, text: String(Math.round(dmg)), t: 0, col: "#fff" });
    if (e.hp <= 0 && !e.dead) kill(e);
  }
  function kill(e) {
    e.dead = true; const d = ENEMY[e.type];
    G.stats.kills += 1;
    if (d.boss) { G.stats.bosses += 1; G.shake = 0.6; document.getElementById("sdBoss").hidden = true; showBanner("Swamp King defeated!", "", 2); }
    splash(e.x, e.y, d.boss ? 40 : 14);
    const n = d.boss ? 12 : e.type === "bigcroc" ? 4 : 2, each = Math.max(1, Math.round(d.value * (1 + 0.1 * (G.wave - 1)) / n));
    for (let i = 0; i < n; i++) G.drops.push({ x: e.x + rnd(-14, 14), y: e.y - 20, vx: rnd(-70, 70), vy: rnd(-300, -190), t: 0, value: each, kind: i % 4 === 3 ? "gem" : "coin" });
    updateHud();
  }
  function explode(x, y, r, dmg) {
    G.fx.push({ kind: "boom", x, y, r, t: 0, life: 0.5 }); G.shake = Math.max(G.shake, 0.3); splash(x, y, 10);
    for (const e of G.enemies) { if (e.dead) continue; const dd = Math.hypot(e.x - x, e.y - y); if (dd < r + e.r) damage(e, dmg * (1 - 0.5 * Math.min(1, dd / (r + e.r)))); }
    for (const g of G.goo) if (Math.hypot(g.x - x, g.y - y) < r) g.dead = true;
  }
  function splash(x, y, n) { for (let i = 0; i < n; i++) G.fx.push({ kind: "drop", x, y, vx: rnd(-1, 1) * 160, vy: rnd(-340, -120), t: 0, life: rnd(0.4, 0.7) }); }
  function showBanner(title, sub, t) { G.bannerT = t; const b = document.getElementById("sdBanner"); if (b) { b.innerHTML = title + (sub ? `<small>${sub}</small>` : ""); b.hidden = false; } }
  function hurtCabin(n) { if (G.shield.on > 0) return; G.cabin.hp = Math.max(0, G.cabin.hp - n); G.cabin.hitT = 0.15; }

  // ---------------------------------------------------------------- simulation
  function step(dt) {
    if (G.state !== "play" && G.state !== "between") return;
    G.time += dt; G.runTime += dt;
    if (G.bannerT > 0) { G.bannerT -= dt; if (G.bannerT <= 0) document.getElementById("sdBanner").hidden = true; }
    G.hero.fireT = Math.max(0, G.hero.fireT - dt); G.hero.recoil = Math.max(0, G.hero.recoil - dt * 6); G.hero.throwT = Math.max(0, G.hero.throwT - dt);
    G.shake = Math.max(0, G.shake - dt); G.cabin.hitT = Math.max(0, G.cabin.hitT - dt);
    G.shield.on = Math.max(0, G.shield.on - dt); G.shield.cd = Math.max(0, G.shield.cd - dt);
    G.hero.aim = clamp(Math.atan2(input.y - GUN.y, input.x - GUN.x), -0.9, 0.75);
    if (input.down) fire();

    if (locked) {} else if (G.state === "between") { G.spawnT -= dt; if (G.spawnT <= 0) startWave(G.wave + 1); }
    else { G.spawnT -= dt; if (G.spawnQ.length && G.spawnT <= 0) { spawn(G.spawnQ.shift()); G.spawnT = G.plan.interval * rnd(0.7, 1.3); } }

    for (const e of G.enemies) {
      if (e.dead) continue;
      const d = ENEMY[e.type]; e.t += dt; e.hit = Math.max(0, e.hit - dt); e.slow = Math.max(0, e.slow - dt);
      e.rise = Math.min(1, e.rise + dt * 1.6);
      if (e.type === "spitter") {
        if (e.state === "rise") { if (e.rise >= 1) e.state = "spit"; }
        else { e.spitT -= dt; if (e.spitT <= 0) { e.spitT = rnd(2.6, 3.4); const tx = CABIN_X - 30, ty = 290, T = 1.2; G.goo.push({ x: e.x - 12, y: e.y - 40, vx: (tx - e.x) / T, vy: (ty - (e.y - 40)) / T - 0.5 * 500 * T, g: 500, dmg: d.spit * G.plan.hpMul }); } }
        continue;
      }
      if (d.air) { e.x -= d.speed * dt; e.y = e.baseY + Math.sin(e.t * 3) * 20; if (e.x <= CABIN_X - 30) { e.x = CABIN_X - 30; hurtCabin(d.dps * dt); } continue; }
      if (e.x > CABIN_X + e.r * 0.8) e.x -= d.speed * dt;
      else { e.state = "bite"; hurtCabin(d.dps * dt * G.plan.hpMul); }
      if (d.boss) { e.summonT -= dt; if (e.summonT <= 0) { e.summonT = 7; G.shake = 0.3; spawn("croc"); spawn("croc"); G.floats.push({ x: e.x, y: e.y - 110, text: "ROAR!", t: 0, col: "#ffb347" }); } }
    }
    for (const s of G.shots) {
      if (s.kind === "grenade") { s.t += dt; s.spin += dt * 12; s.x += s.vx * dt; s.vy += s.g * dt; s.y += s.vy * dt; s.life -= dt; if (s.t >= s.T) { explode(s.tx, s.ty, GRENADE.blast, GRENADE.dmg); s.life = 0; } continue; }
      s.x += s.vx * dt; s.y += s.vy * dt; s.life -= dt;
      if (s.x > W + 40 || s.y < -40 || s.y > H + 40) s.life = 0;
      if (s.kind === "rocket") { G.fx.push({ kind: "smoke", x: s.x - s.vx * 0.03, y: s.y - s.vy * 0.03, t: 0, life: 0.4 }); if (Math.hypot(s.x - s.tx, s.y - s.ty) < 22) { explode(s.x, s.y, ROCKET.blast, ROCKET.dmg); s.life = 0; continue; } }
      for (const g of G.goo) if (!g.dead && Math.hypot(g.x - s.x, g.y - s.y) < 16) { g.dead = true; s.life = 0; splash(g.x, g.y, 5); }
      if (s.life <= 0) continue;
      for (const e of G.enemies) {
        if (e.dead) continue;
        const cy = ENEMY[e.type].air ? e.y : e.y - e.r * 0.9 * e.rise;
        if (Math.hypot(e.x - s.x, cy - s.y) < e.r + 6) {
          G.stats.hits += 1; s.life = 0;
          if (s.kind === "rocket") explode(s.x, s.y, ROCKET.blast, ROCKET.dmg); else damage(e, s.dmg);
          break;
        }
      }
    }
    for (const g of G.goo) { if (g.dead) continue; g.x += g.vx * dt; g.vy += g.g * dt; g.y += g.vy * dt; if (g.x <= CABIN_X - 30) { g.dead = true; hurtCabin(g.dmg); G.fx.push({ kind: "splat", x: g.x, y: g.y, t: 0, life: 0.5 }); } }
    for (const f of G.fx) { f.t += dt; if (f.kind === "drop") { f.x += f.vx * dt; f.y += f.vy * dt; f.vy += 900 * dt; } else if (f.kind === "smoke") f.y -= 20 * dt; }
    for (const d of G.drops) {
      d.t += dt;
      if (d.t < 0.55) { d.x += d.vx * dt; d.vy += 800 * dt; d.y += d.vy * dt; }
      else { d.x += (W - 100 - d.x) * Math.min(1, dt * 7); d.y += (80 - OFF - d.y) * Math.min(1, dt * 7); }
      if (d.t > 1.05 && !d.done) { d.done = true; G.stats.score += d.value; }
    }
    for (const f of G.floats) f.t += dt;
    G.enemies = G.enemies.filter(e => !e.dead); G.shots = G.shots.filter(s => s.life > 0); G.goo = G.goo.filter(g => !g.dead);
    G.fx = G.fx.filter(f => f.t < f.life); G.drops = G.drops.filter(d => d.t < 1.1); G.floats = G.floats.filter(f => f.t < 0.9);

    if (G.cabin.hp <= 0) return endGame(false);
    if (!locked && G.state === "play" && !G.spawnQ.length && !G.enemies.length) {
      const bonus = 50 * G.wave; G.stats.score += bonus;
      if (G.wave >= WAVES) return endGame(true);
      showBanner("Wave " + G.wave + " cleared!", "+" + bonus + " coins \u00b7 ammo restocked", 2.2);
      G.state = "between"; G.spawnT = 2.6; G.goo = [];
    }
    hudTick();
  }

  function endGame(won) {
    G.state = won ? "won" : "lost"; input.down = false; setFire(false); updateHud();
    document.getElementById("sdBoss").hidden = true; document.getElementById("sdBanner").hidden = true;
    const accu = G.stats.shots ? Math.round(100 * G.stats.hits / G.stats.shots) : 0;
    const t = Math.round(G.runTime), mm = Math.floor(t / 60), ss = String(t % 60).padStart(2, "0");
    sheet(`<div class="sdCard"><h2>${won ? "Swamp defended!" : "The cabin fell!"}</h2>
<p>${won ? "All " + WAVES + " waves cleared." : "You reached wave " + G.wave + " of " + WAVES + "."}</p>
<div class="sdStats"><div><b id="sdResWaves">${won ? WAVES : Math.max(0, G.wave - 1)}</b>Waves cleared</div><div><b>${G.stats.kills}</b>Monsters</div><div><b>${G.stats.bosses}</b>Bosses</div>
<div><b id="sdResScore">${G.stats.score}</b>Coins (score)</div><div><b>${accu}%</b>Accuracy</div><div><b>${mm}:${ss}</b>Time</div></div>
<div class="sdRow"><button type="button" class="sdCardBtn go" data-sd="restart">Play again</button><button type="button" class="sdCardBtn" data-sd="exit">Exit</button></div>
<p class="sdPractice">Practice mode: coins here are your score. No SAVO, KLV, items or ranking yet.</p></div>`);
  }

  // ---------------------------------------------------------------- HUD
  let hudKey = "";
  function setText(id, v) { const e = document.getElementById(id); if (e && e.textContent !== String(v)) e.textContent = v; }
  function updateHud() {
    if (!G || !root) return;
    setText("sdWave", "Wave " + Math.max(1, G.wave) + "/" + WAVES);
    setText("sdHp", Math.ceil(G.cabin.hp));
    document.getElementById("sdHpFill").style.width = (100 * G.cabin.hp / G.cabin.max) + "%";
    setText("sdScore", G.stats.score.toLocaleString("en-US"));
    const gun = document.getElementById("sdGun");
    gun.innerHTML = (G.weapon === "rifle" ? ICON.bottle : ICON.shells) + `<b id="sdGunN">${G.weapon === "rifle" ? "\u221e" : G.shells}</b>`;
    gun.classList.toggle("on", !G.armed);
    setText("sdGrenadeN", G.grenades); setText("sdRocketN", G.rockets); setText("sdShieldN", G.shield.n);
    document.getElementById("sdGrenade").classList.toggle("on", G.armed === "grenade");
    document.getElementById("sdRocket").classList.toggle("on", G.armed === "rocket");
    document.getElementById("sdGrenade").disabled = G.grenades <= 0;
    document.getElementById("sdRocket").disabled = G.rockets <= 0;
    const sh = document.getElementById("sdShield"), cd = document.getElementById("sdShieldCd");
    sh.classList.toggle("on", G.shield.on > 0); sh.disabled = G.shield.n <= 0 && G.shield.on <= 0;
    cd.hidden = !(G.shield.cd > 0 && G.shield.on <= 0); cd.textContent = Math.ceil(G.shield.cd) + "s";
    const boss = G.enemies.find(e => e.type === "boss");
    if (boss) document.getElementById("sdBossFill").style.width = (100 * boss.hp / boss.max) + "%";
  }
  function hudTick() {
    const b = G.enemies.find(e => e.type === "boss");
    const k = [Math.ceil(G.cabin.hp), G.stats.score, G.wave, G.weapon, G.shells, G.grenades, G.rockets, G.armed, G.shield.n, Math.ceil(G.shield.on), Math.ceil(G.shield.cd), b ? Math.ceil(b.hp) : 0].join("|");
    if (k !== hudKey) { hudKey = k; updateHud(); }
  }
  function sheet(content) { const s = document.getElementById("sdSheet"); s.innerHTML = content; s.hidden = !content; }
  function introSheet() {
    sheet(`<div class="sdCard"><h2>Swamp Defense</h2><p>Crocodiles are rising from the swamp. Defend the cabin!</p>
<div class="sdHelp">\u{1f446} Touch the swamp to aim. Hold the <b>\u2316 button</b> (or your finger) to fire.<br>\u{1f37e} Tap the first button to switch <b>Rifle \u221e / Shotgun</b>.<br>\u{1f4a3} <b>Grenade</b> and \u{1f680} <b>Rocket</b>: tap, then aim and fire.<br>\u{1f6e1}\ufe0f <b>Shield</b>: protects the cabin for 6 seconds.<br>\u{1f451} Wave 5: the <b>Swamp King</b>.</div>
<div class="sdRow"><button type="button" class="sdCardBtn go" data-sd="start">Start</button><button type="button" class="sdCardBtn" data-sd="exit">Exit</button></div>
<p class="sdPractice">Prototype \u00b7 practice mode: no SAVO, KLV or items are won or spent.</p></div>`);
  }
  function pause() {
    if (G.state !== "play" && G.state !== "between") return;
    G.prev = G.state; G.state = "paused"; input.down = false; setFire(false);
    sheet(`<div class="sdCard"><h2>Paused</h2><p>Wave ${G.wave} of ${WAVES} \u00b7 ${G.stats.score.toLocaleString("en-US")} coins</p><div class="sdRow"><button type="button" class="sdCardBtn go" data-sd="resume">Resume</button><button type="button" class="sdCardBtn" data-sd="restart">Restart</button><button type="button" class="sdCardBtn" data-sd="exit">Exit</button></div></div>`);
  }

  // ---------------------------------------------------------------- background (drawn once)
  function buildBackground() {
    bg = document.createElement("canvas"); bg.width = W * 2; bg.height = HH * 2;
    const c = bg.getContext("2d"); c.scale(2, 2);
    if (OFF > 0 || HH > H) {
      c.fillStyle = "#0d2238"; c.fillRect(0, 0, W, OFF + 2);
      c.fillStyle = "#fff"; for (let i = 0; i < 50; i++) { c.globalAlpha = rnd(0.2, 0.8); c.fillRect(rnd(0, W), rnd(0, OFF + 60), 1.6, 1.6); } c.globalAlpha = 1;
      // canopy of old swamp trees across the top, with hanging moss
      c.fillStyle = "#0a1824"; c.beginPath(); c.moveTo(0, 0); for (let x = 0; x <= W; x += 30) c.lineTo(x, Math.min(OFF * 0.55, 140) + Math.sin(x * 0.03) * 18 + rnd(-8, 8)); c.lineTo(W, 0); c.closePath(); c.fill();
      c.strokeStyle = "rgba(70,120,95,.6)"; c.lineWidth = 2; for (let i = 0; i < 40; i++) { const x = rnd(0, W), y0 = Math.min(OFF * 0.5, 130) + rnd(-10, 10); c.beginPath(); c.moveTo(x, y0); c.quadraticCurveTo(x + 4, y0 + 30, x - 2, y0 + rnd(40, 110)); c.stroke(); }
      c.strokeStyle = "#0a1824"; c.lineCap = "round"; c.lineWidth = 9; c.beginPath(); c.moveTo(W * 0.62, 0); c.quadraticCurveTo(W * 0.7, OFF * 0.6, W * 0.92, OFF * 0.75); c.stroke();
      c.fillStyle = "#0f2a36"; c.fillRect(0, OFF + H - 2, W, HH - OFF - H + 2);
      for (let i = 0; i < 8; i++) { const x = rnd(20, W - 20), y = rnd(OFF + H + 20, HH - 20); c.fillStyle = "#2f6a3a"; c.beginPath(); c.ellipse(x, y, 20, 7, 0, 0.3, TAU - 0.1); c.lineTo(x, y); c.fill(); if (i % 3 === 0) { c.fillStyle = "#ff9ad0"; c.beginPath(); c.arc(x + 5, y - 4, 4, 0, TAU); c.fill(); } }
      for (let i = 0; i < 30; i++) { const x = rnd(0, W), y = rnd(OFF + H, HH + 20); c.strokeStyle = i % 2 ? "#1f4f34" : "#2a6a3e"; c.lineWidth = 4; c.beginPath(); c.moveTo(x, y + 10); c.quadraticCurveTo(x + rnd(-10, 10), y - 30, x + rnd(-14, 14), y - rnd(40, 80)); c.stroke(); }
      c.strokeStyle = "rgba(190,240,230,.08)"; c.lineWidth = 2; for (let y = OFF + H + 10; y < HH; y += 26) { c.beginPath(); c.moveTo(0, y); for (let x = 0; x <= W; x += 20) c.lineTo(x, y + Math.sin(x * .05 + y) * 2); c.stroke(); }
      c.translate(0, OFF);
    }
    let g = c.createLinearGradient(0, 0, 0, SHORE_Y);
    g.addColorStop(0, "#0d2238"); g.addColorStop(0.6, "#1d4a5e"); g.addColorStop(1, "#2f6a72");
    c.fillStyle = g; c.fillRect(0, 0, W, SHORE_Y + 4);
    // moon with halo
    g = c.createRadialGradient(352, 128, 10, 352, 128, 90); g.addColorStop(0, "rgba(220,250,240,.55)"); g.addColorStop(1, "rgba(220,250,240,0)");
    c.fillStyle = g; c.fillRect(250, 30, 200, 200);
    c.fillStyle = "#e9f7f0"; c.beginPath(); c.arc(352, 128, 22, 0, TAU); c.fill();
    // far misty trees
    const treeLine = (y, col, h) => { c.fillStyle = col; c.beginPath(); c.moveTo(0, SHORE_Y); for (let x = 0; x <= W; x += 12) c.lineTo(x, y - Math.abs(Math.sin(x * 0.07) * h) - rnd(0, h * .4)); c.lineTo(W, SHORE_Y); c.closePath(); c.fill(); };
    treeLine(230, "#244a58", 26); treeLine(250, "#1c3c48", 18);
    // dead trees with hanging moss
    const deadTree = (x, base, h, s, col) => {
      c.strokeStyle = col; c.lineCap = "round";
      c.lineWidth = 12 * s; c.beginPath(); c.moveTo(x, base); c.quadraticCurveTo(x - 6 * s, base - h * .5, x + 4 * s, base - h); c.stroke();
      c.lineWidth = 6 * s; for (const [a, l] of [[-0.9, 60], [0.7, 70], [-0.5, 40], [1.1, 45]]) { const y0 = base - h * (0.55 + 0.1 * Math.abs(a)); c.beginPath(); c.moveTo(x, y0); c.quadraticCurveTo(x + Math.sin(a) * l * .5 * s, y0 - 20 * s, x + Math.sin(a) * l * s, y0 - Math.cos(a) * l * .7 * s); c.stroke(); }
      c.strokeStyle = "rgba(90,140,110,.55)"; c.lineWidth = 2; for (let i = 0; i < 10; i++) { const mx = x - 40 * s + i * 9 * s, my = base - h * 0.7 + rnd(-10, 10); c.beginPath(); c.moveTo(mx, my); c.quadraticCurveTo(mx + 3, my + 20, mx - 1, my + 26 + rnd(0, 30) * s); c.stroke(); }
    };
    deadTree(300, SHORE_Y + 4, 150, 0.7, "#1b3240"); deadTree(470, SHORE_Y + 8, 220, 1.1, "#132630"); deadTree(400, SHORE_Y, 120, 0.55, "#1f3a48");
    // big foreground tree right
    for (let x = 640; x < W - 80; x += 190) deadTree(x + rnd(-30, 30), SHORE_Y + 4, rnd(130, 220), rnd(0.6, 1), x % 2 ? "#1b3240" : "#132630");
    deadTree(W - 10, 300, 300, 1.4, "#0e1d26");
    // water
    g = c.createLinearGradient(0, SHORE_Y, 0, H); g.addColorStop(0, "#2d6a74"); g.addColorStop(0.35, "#1f4f5c"); g.addColorStop(1, "#0f2a36");
    c.fillStyle = g; c.fillRect(0, SHORE_Y, W, H - SHORE_Y);
    c.fillStyle = "rgba(230,255,245,.25)"; for (let i = 0; i < 7; i++) c.fillRect(330 + rnd(-30, 30), SHORE_Y + 8 + i * 7, rnd(20, 60), 2);
    c.fillStyle = "rgba(150,200,190,.12)"; for (let i = 0; i < 4; i++) { c.beginPath(); c.ellipse(rnd(250, W), SHORE_Y + rnd(0, 30), rnd(60, 120), 10, 0, 0, TAU); c.fill(); }
    // reeds bottom right, lily pads
    for (let i = 0; i < Math.round(22 * W / 540); i++) { const x = rnd(300, W), y = rnd(470, 540); c.strokeStyle = i % 2 ? "#2f6a3a" : "#3f8a46"; c.lineWidth = 4; c.beginPath(); c.moveTo(x, y + 10); c.quadraticCurveTo(x + rnd(-10, 10), y - 30, x + rnd(-14, 14), y - rnd(40, 70)); c.stroke(); }
    for (let i = 0; i < Math.round(5 * W / 540); i++) { const x = rnd(260, W - 20), y = rnd(SHORE_Y + 30, 460); c.fillStyle = "#3f7a3a"; c.beginPath(); c.ellipse(x, y, 16, 5, 0, 0.3, TAU - 0.1); c.lineTo(x, y); c.fill(); }
    drawCabin(c);
  }
  function drawCabin(c) {
    // stilts into the water
    c.fillStyle = "#3a2212"; for (const x of [10, 80, 150, 212]) { rr(c, x, 330, 13, Math.max(160, HH - OFF - 330 + 20), 3); c.fill(); }
    c.fillStyle = "rgba(0,0,0,.25)"; c.fillRect(0, 352, 236, 10);
    // back wall planks + window
    c.fillStyle = "#6b4426"; c.fillRect(0, 150, 200, 190);
    for (let i = 0; i < 9; i++) { c.fillStyle = i % 2 ? "#7a4e2c" : "#6a4024"; c.fillRect(i * 22, 150, 22, 190); c.strokeStyle = "#3a2212"; c.lineWidth = 2; c.strokeRect(i * 22, 150, 22, 190); }
    rr(c, 14, 196, 60, 70, 4); ink(c, "#ffcc66", "#3a2212", 4);
    const wg = c.createRadialGradient(44, 230, 4, 44, 230, 70); wg.addColorStop(0, "rgba(255,210,120,.6)"); wg.addColorStop(1, "rgba(255,210,120,0)"); c.fillStyle = wg; c.fillRect(0, 160, 120, 140);
    c.strokeStyle = "#3a2212"; c.lineWidth = 4; c.beginPath(); c.moveTo(44, 196); c.lineTo(44, 266); c.moveTo(14, 230); c.lineTo(74, 230); c.stroke();
    // posts
    for (const x of [4, 196]) { rr(c, x, 140, 16, 200, 3); ink(c, "#5a3418", "#2a1408", 2.5); }
    // porch floor
    rr(c, -4, 328, 244, 18, 3); ink(c, "#8a5a30", "#2a1408", 3);
    for (let i = 0; i < 11; i++) { c.strokeStyle = "#5a3418"; c.lineWidth = 1.5; c.beginPath(); c.moveTo(i * 22, 330); c.lineTo(i * 22, 344); c.stroke(); }
    // front rail posts
    c.fillStyle = "#6b4426"; for (const x of [212]) { rr(c, x, 300, 14, 46, 3); ink(c, "#7a4e2c", "#2a1408", 2.5); }
    // steps down to the water
    for (let i = 0; i < 3; i++) { rr(c, 110 + i * 14, 346 + i * 20, 116 - i * 14, 14, 3); ink(c, "#8a5a30", "#2a1408", 2.5); }
    rr(c, 220, 346, 12, 70, 3); ink(c, "#5a3418", "#2a1408", 2);
    // roof overhang
    c.beginPath(); c.moveTo(-10, 120); c.lineTo(250, 152); c.lineTo(244, 168); c.lineTo(-10, 140); c.closePath(); ink(c, "#6b4426", "#2a1408", 3);
    c.beginPath(); c.moveTo(-10, 74); c.lineTo(234, 112); c.lineTo(250, 152); c.lineTo(-10, 124); c.closePath(); ink(c, "#8a6a52", "#2a1408", 3);
    for (let i = 0; i < 8; i++) { c.strokeStyle = "#5a4636"; c.lineWidth = 2; c.beginPath(); c.moveTo(i * 32, 78 + i * 5); c.lineTo(i * 32 + 14, 126 + i * 3.5); c.stroke(); }
    c.fillStyle = "rgba(60,90,60,.6)"; for (let i = 0; i < 6; i++) { c.beginPath(); c.ellipse(20 + i * 38, 92 + i * 5, 14, 5, 0.15, 0, TAU); c.fill(); }
    // purple $ banner
    c.strokeStyle = "#2a1408"; c.lineWidth = 3; c.beginPath(); c.moveTo(196, 158); c.lineTo(246, 164); c.stroke();
    c.beginPath(); c.moveTo(204, 160); c.lineTo(238, 164); c.lineTo(236, 236); c.lineTo(221, 224); c.lineTo(206, 234); c.closePath(); ink(c, "#6a2f8a", "#2a1408", 2.5);
    c.strokeStyle = "#f3c96b"; c.lineWidth = 2; c.beginPath(); c.moveTo(208, 168); c.lineTo(234, 171); c.lineTo(232, 228); c.lineTo(221, 219); c.lineTo(210, 226); c.closePath(); c.stroke();
    c.font = "900 26px system-ui,sans-serif"; c.textAlign = "center"; c.fillStyle = "#ffd23a"; c.strokeStyle = "#2a1408"; c.lineWidth = 3; c.strokeText("$", 221, 205); c.fillText("$", 221, 205);
    // chair behind the ranger
    rr(c, 86, 270, 44, 60, 6); ink(c, "#5a3418", "#2a1408", 2.5); rr(c, 92, 276, 32, 26, 4); ink(c, "#7a4e2c", "#2a1408", 2);
    // crate
    rr(c, 160, 304, 34, 26, 3); ink(c, "#7a4e2c", "#2a1408", 2.5);
  }

  // ---------------------------------------------------------------- characters
  function drawLantern(c, t) {
    const fl = 0.85 + 0.15 * Math.sin(t * 9) * Math.sin(t * 5.3);
    const g = c.createRadialGradient(56, 186, 4, 56, 186, 70 * fl); g.addColorStop(0, "rgba(255,200,90,.55)"); g.addColorStop(1, "rgba(255,200,90,0)"); c.fillStyle = g; c.fillRect(-20, 110, 160, 160);
    c.strokeStyle = "#2a1408"; c.lineWidth = 2; c.beginPath(); c.moveTo(56, 140); c.lineTo(56, 164); c.stroke();
    rr(c, 46, 164, 20, 6, 2); ink(c, "#3a3f4e"); rr(c, 47, 170, 18, 26, 4); ink(c, `rgba(255,${190 + 40 * fl | 0},90,1)`, "#2a1408", 2.5); rr(c, 46, 196, 20, 6, 2); ink(c, "#3a3f4e");
  }
  function drawRanger(c) {
    const h = G.hero, t = G.time, bob = Math.sin(t * 2.4) * 1.2;
    c.save(); c.translate(GUN.x - 30, 268 + bob);
    // legs (sitting, knees forward)
    rr(c, 8, 44, 38, 16, 7); ink(c, "#3a3f58"); rr(c, 36, 44, 14, 40, 6); ink(c, "#3a3f58");
    rr(c, 30, 78, 28, 14, 5); ink(c, "#4a2e18");
    // torso: leather jacket
    rr(c, 4, 0, 46, 52, 12); ink(c, "#8a5a30"); c.fillStyle = "#6b4426"; rr(c, 24, 4, 6, 46, 3); c.fill();
    rr(c, 2, 40, 50, 8, 3); ink(c, "#3a2212");
    // red scarf
    c.beginPath(); c.moveTo(6, 2); c.quadraticCurveTo(28, 14, 48, 2); c.lineTo(46, 12); c.quadraticCurveTo(28, 22, 8, 12); c.closePath(); ink(c, "#d23a3a");
    c.beginPath(); c.moveTo(10, 10); c.lineTo(2, 30); c.lineTo(12, 28); c.lineTo(16, 12); c.closePath(); ink(c, "#b52a2a");
    // head
    c.beginPath(); c.arc(28, -18, 19, 0, TAU); ink(c, "#e8b48a");
    // beard
    c.beginPath(); c.moveTo(10, -18); c.quadraticCurveTo(10, 8, 28, 8); c.quadraticCurveTo(46, 8, 46, -18); c.quadraticCurveTo(36, -8, 28, -10); c.quadraticCurveTo(18, -8, 10, -18); c.closePath(); ink(c, "#5a3418");
    c.beginPath(); c.moveTo(20, -10); c.quadraticCurveTo(28, -14, 36, -10); c.lineWidth = 3; c.strokeStyle = "#3a2212"; c.stroke();
    // eyes + brows
    c.fillStyle = "#1b1220"; c.beginPath(); c.arc(22, -20, 2.6, 0, TAU); c.arc(36, -20, 2.6, 0, TAU); c.fill();
    c.strokeStyle = "#3a2212"; c.lineWidth = 3; c.beginPath(); c.moveTo(17, -26); c.lineTo(26, -24); c.moveTo(32, -24); c.lineTo(41, -26); c.stroke();
    // aviator cap with goggles
    c.beginPath(); c.moveTo(8, -20); c.quadraticCurveTo(8, -44, 28, -44); c.quadraticCurveTo(48, -44, 48, -20); c.quadraticCurveTo(28, -30, 8, -20); c.closePath(); ink(c, "#6b4426");
    rr(c, 4, -22, 10, 22, 5); ink(c, "#6b4426");
    c.strokeStyle = "#2a1408"; c.lineWidth = 4; c.beginPath(); c.moveTo(10, -32); c.lineTo(46, -32); c.stroke();
    for (const gx of [20, 36]) { c.beginPath(); c.arc(gx, -34, 7.5, 0, TAU); ink(c, "#8a95a8", "#1b1220", 2.5); c.beginPath(); c.arc(gx, -34, 4.5, 0, TAU); c.fillStyle = "#9fe6ff"; c.fill(); c.fillStyle = "#fff"; c.fillRect(gx - 3, -37, 2, 2); }
    c.restore();
    // arms + gun rotate around the shoulder
    c.save(); c.translate(GUN.x, GUN.y); c.rotate(h.aim); c.translate(-h.recoil * 5, 0);
    if (G.armed === "rocket") { rr(c, -8, -12, 74, 20, 8); ink(c, "#4f6a3a"); c.beginPath(); c.arc(66, -2, 9, 0, TAU); ink(c, "#d23a3a"); rr(c, 14, 6, 8, 12, 3); ink(c, "#3a3f4e"); }
    else if (G.armed === "grenade") { c.beginPath(); c.arc(22, -2, 10, 0, TAU); ink(c, "#4f8a2e"); }
    else if (G.weapon === "shotgun") { rr(c, -6, -6, 30, 14, 5); ink(c, "#6b4426"); rr(c, 22, -8, 46, 8, 3); ink(c, "#8a95a8"); rr(c, 22, 0, 46, 7, 3); ink(c, "#8a95a8"); rr(c, 30, 4, 18, 8, 3); ink(c, "#5a3418"); }
    else { rr(c, -6, -6, 32, 14, 5); ink(c, "#6b4426"); rr(c, 24, -7, 26, 13, 3); ink(c, "#8a95a8"); rr(c, 48, -4, 22, 7, 2); ink(c, "#c9ccd3"); rr(c, 30, 4, 10, 12, 3); ink(c, "#3a3f4e"); }
    // gloves
    c.beginPath(); c.arc(4, 6, 8, 0, TAU); ink(c, "#a86a3a"); c.beginPath(); c.arc(36, 8, 7, 0, TAU); ink(c, "#a86a3a");
    c.restore();
    // jacket sleeve from body to the hands
    c.save(); c.translate(GUN.x, GUN.y); c.rotate(h.aim * 0.6); rr(c, -22, -4, 26, 16, 7); ink(c, "#8a5a30"); c.restore();
  }

  function ripple(c, x, y, w, t) { c.strokeStyle = "rgba(200,255,240,.55)"; c.lineWidth = 2.5; c.beginPath(); c.ellipse(x, y, w * (1 + 0.08 * Math.sin(t * 4)), w * 0.22, 0, 0, TAU); c.stroke(); c.fillStyle = "rgba(15,42,54,.75)"; c.beginPath(); c.ellipse(x, y + 2, w * .95, w * .2, 0, 0, Math.PI); c.fill(); }
  function drawCroc(c, e, big) {
    const s = e.r / 24, t = e.t, snap = e.state === "bite" ? Math.abs(Math.sin(t * 9)) : 0.35 + 0.25 * Math.sin(t * 3);
    const rise = e.rise, bob = Math.sin(t * 4) * 2;
    const body = big ? "#4f8a3a" : "#5fbf3f", dark = big ? "#2f5a22" : "#2f7a22", belly = big ? "#d6c88a" : "#e6f09a";
    c.save(); c.translate(e.x, e.y);
    c.save(); c.beginPath(); c.rect(-80 * s, -120 * s, 160 * s, 120 * s + 2); c.clip();
    c.translate(0, (1 - rise) * 70 * s + bob); c.scale(s, s);
    // body rising from the water, head up and to the left
    c.beginPath(); c.moveTo(-14, 10); c.quadraticCurveTo(-18, -30, -6, -46); c.quadraticCurveTo(14, -52, 20, -26); c.quadraticCurveTo(24, 0, 20, 10); c.closePath(); ink(c, body);
    c.beginPath(); c.moveTo(-10, 8); c.quadraticCurveTo(-14, -24, -4, -40); c.quadraticCurveTo(4, -20, 2, 8); c.closePath(); c.fillStyle = belly; c.fill();
    c.fillStyle = dark; for (let i = 0; i < 5; i++) { c.beginPath(); c.moveTo(16 + (i % 2) * 2, -36 + i * 9); c.lineTo(26, -32 + i * 9); c.lineTo(18, -28 + i * 9); c.fill(); }
    // arms
    rr(c, -22, -16, 14, 8, 4); ink(c, body); rr(c, 12, -14, 14, 8, 4); ink(c, body);
    // head: upper jaw + lower jaw, open mouth
    c.save(); c.translate(-4, -46);
    c.beginPath(); c.moveTo(14, 4); c.quadraticCurveTo(8, -18, -14, -18); c.lineTo(-44, -14 - snap * 14); c.quadraticCurveTo(-52, -10 - snap * 12, -46, -4 - snap * 10); c.lineTo(-8, -2); c.closePath(); ink(c, body);
    c.beginPath(); c.moveTo(-8, 2); c.lineTo(-44, 2 + snap * 10); c.quadraticCurveTo(-50, 8 + snap * 10, -42, 10 + snap * 8); c.lineTo(10, 12); c.closePath(); ink(c, body);
    c.beginPath(); c.moveTo(-8, -2); c.lineTo(-44, -4 - snap * 10); c.lineTo(-44, 2 + snap * 10); c.lineTo(-8, 4); c.closePath(); c.fillStyle = "#c2364a"; c.fill();
    c.fillStyle = "#fff"; for (let i = 0; i < 4; i++) { c.beginPath(); c.moveTo(-40 + i * 8, -3 - snap * 9 + i * 2); c.lineTo(-37 + i * 8, 2 - snap * 6 + i * 2); c.lineTo(-34 + i * 8, -3 - snap * 9 + i * 2); c.fill(); c.beginPath(); c.moveTo(-40 + i * 8, 2 + snap * 9 - i * 2); c.lineTo(-37 + i * 8, -2 + snap * 6 - i * 2); c.lineTo(-34 + i * 8, 2 + snap * 9 - i * 2); c.fill(); }
    // nostrils + big eyes
    c.fillStyle = dark; c.beginPath(); c.arc(-42, -14 - snap * 13, 2, 0, TAU); c.fill();
    c.beginPath(); c.arc(-2, -18, 9, 0, TAU); ink(c, "#fff"); c.beginPath(); c.arc(8, -16, 8, 0, TAU); ink(c, "#fff");
    c.fillStyle = "#1b1220"; c.beginPath(); c.arc(-5, -17, 3.5, 0, TAU); c.arc(5, -15, 3.2, 0, TAU); c.fill();
    c.restore();
    c.restore();
    ripple(c, 0, 4, 30 * s, t);
    c.restore();
  }
  function drawSpitter(c, e) {
    const k = e.rise, puff = e.spitT < 0.4 ? 1 + (0.4 - e.spitT) * 1.5 : 1;
    c.save(); c.translate(e.x, e.y);
    c.save(); c.beginPath(); c.rect(-50, -100, 100, 102); c.clip(); c.translate(0, (1 - k) * 70);
    c.beginPath(); c.moveTo(-22, 4); c.quadraticCurveTo(-28, -54, 0, -58); c.quadraticCurveTo(28, -54, 22, 4); c.closePath(); ink(c, "#5a3fa8");
    c.fillStyle = "#7a5ad8"; c.beginPath(); c.ellipse(-8, -38, 7, 12, -.3, 0, TAU); c.fill();
    for (const ex of [-8, 8]) { c.beginPath(); c.arc(ex, -40, 6, 0, TAU); ink(c, "#ffe066", "#1b1220", 2); c.fillStyle = "#1b1220"; c.beginPath(); c.arc(ex - 1, -40, 2.6, 0, TAU); c.fill(); }
    c.beginPath(); c.ellipse(0, -20, 8 * puff, 7 * puff, 0, 0, TAU); ink(c, "#2a1452");
    c.fillStyle = "#8af06a"; c.beginPath(); c.arc(0, -20, 3 * puff, 0, TAU); c.fill();
    c.fillStyle = "#3a2a7a"; for (let i = -2; i <= 2; i++) { c.beginPath(); c.arc(i * 8, -56 + Math.abs(i) * 3, 4, 0, TAU); c.fill(); }
    c.restore(); ripple(c, 0, 4, 28, e.t); c.restore();
  }
  function drawFlyer(c, e) {
    const flap = Math.sin(e.t * 16);
    c.save(); c.translate(e.x, e.y);
    for (const sx of [-1, 1]) { c.beginPath(); c.moveTo(0, -2); c.quadraticCurveTo(sx * 22, -20 - flap * 12, sx * 34, -4 - flap * 8); c.quadraticCurveTo(sx * 24, 2, sx * 26, 9); c.quadraticCurveTo(sx * 14, 2, 0, 5); c.closePath(); ink(c, "#3a2a5a"); }
    c.beginPath(); c.ellipse(0, 2, 11, 13, 0, 0, TAU); ink(c, "#5a3f8a");
    c.fillStyle = "#5a3f8a"; c.beginPath(); c.moveTo(-8, -8); c.lineTo(-5, -19); c.lineTo(-1, -10); c.moveTo(8, -8); c.lineTo(5, -19); c.lineTo(1, -10); c.fill();
    c.fillStyle = "#ff3b4e"; c.beginPath(); c.arc(-4, -1, 3, 0, TAU); c.arc(4, -1, 3, 0, TAU); c.fill();
    c.restore();
  }
  function drawBoss(c, e) {
    const s = e.r / 62, t = e.t, open = e.state === "bite" ? Math.abs(Math.sin(t * 5)) : 0.3 + 0.2 * Math.sin(t * 1.6);
    c.save(); c.translate(e.x, e.y);
    c.save(); c.beginPath(); c.rect(-140 * s, -220 * s, 280 * s, 222 * s); c.clip();
    c.translate(0, (1 - e.rise) * 150 * s + Math.sin(t * 1.5) * 3); c.scale(s, s);
    c.beginPath(); c.moveTo(-40, 10); c.quadraticCurveTo(-56, -80, -14, -112); c.quadraticCurveTo(40, -124, 56, -60); c.quadraticCurveTo(64, -10, 56, 10); c.closePath(); ink(c, "#3f7a3a", "#1b1220", 3);
    c.beginPath(); c.moveTo(-32, 8); c.quadraticCurveTo(-44, -60, -14, -96); c.quadraticCurveTo(0, -50, -4, 8); c.closePath(); c.fillStyle = "#c9d68a"; c.fill();
    for (const [x, y, col] of [[40, -100, "#4fd8ff"], [56, -78, "#b06cff"], [60, -50, "#3ee88a"]]) { c.beginPath(); c.moveTo(x - 7, y + 10); c.lineTo(x + 4, y - 18); c.lineTo(x + 10, y + 10); c.closePath(); ink(c, col, "#1b1220", 2); }
    rr(c, -64, -50, 30, 16, 8); ink(c, "#3f7a3a"); rr(c, 40, -46, 30, 16, 8); ink(c, "#3f7a3a");
    c.save(); c.translate(-14, -112);
    c.beginPath(); c.moveTo(36, 8); c.quadraticCurveTo(26, -34, -20, -32); c.lineTo(-96, -24 - open * 30); c.quadraticCurveTo(-110, -16 - open * 28, -98, -6 - open * 22); c.lineTo(-14, -4); c.closePath(); ink(c, "#3f7a3a", "#1b1220", 3);
    c.beginPath(); c.moveTo(-14, 4); c.lineTo(-96, 4 + open * 22); c.quadraticCurveTo(-106, 14 + open * 22, -92, 18 + open * 18); c.lineTo(30, 24); c.closePath(); ink(c, "#3f7a3a", "#1b1220", 3);
    c.beginPath(); c.moveTo(-14, -4); c.lineTo(-96, -8 - open * 22); c.lineTo(-96, 4 + open * 22); c.lineTo(-14, 6); c.closePath(); c.fillStyle = "#a82a3a"; c.fill();
    c.fillStyle = "#fff"; for (let i = 0; i < 7; i++) { const x = -90 + i * 11; c.beginPath(); c.moveTo(x, -6 - open * 20 + i * 2); c.lineTo(x + 4, 2 - open * 14 + i * 2); c.lineTo(x + 8, -6 - open * 20 + i * 2); c.fill(); c.beginPath(); c.moveTo(x, 4 + open * 20 - i * 2); c.lineTo(x + 4, -4 + open * 14 - i * 2); c.lineTo(x + 8, 4 + open * 20 - i * 2); c.fill(); }
    c.beginPath(); c.arc(4, -32, 14, 0, TAU); ink(c, "#ffe066", "#1b1220", 3); c.fillStyle = "#c2361a"; c.beginPath(); c.ellipse(2, -32, 4, 10, 0, 0, TAU); c.fill();
    c.beginPath(); c.moveTo(-14, -40); c.lineTo(-10, -66); c.lineTo(-2, -52); c.lineTo(8, -72); c.lineTo(16, -52); c.lineTo(26, -66); c.lineTo(28, -38); c.closePath(); ink(c, "#ffd23a", "#1b1220", 3);
    c.restore();
    c.restore();
    ripple(c, 0, 4, 80 * s, t);
    c.restore();
  }
  function drawEnemy(c, e) {
    c.save();
    if (e.hit > 0) c.filter = "brightness(2.2)";
    if (e.type === "croc") drawCroc(c, e, false); else if (e.type === "bigcroc") drawCroc(c, e, true);
    else if (e.type === "spitter") drawSpitter(c, e); else if (e.type === "flyer") drawFlyer(c, e); else drawBoss(c, e);
    c.restore();
    if (e.type !== "boss" && e.hp < e.max) { const w = e.r * 1.6, top = ENEMY[e.type].air ? e.y - e.r - 12 : e.y - e.r * 2.7 * e.rise - 8; c.fillStyle = "#1b1220"; rr(c, e.x - w / 2 - 1, top - 1, w + 2, 7, 3); c.fill(); c.fillStyle = "#8af06a"; rr(c, e.x - w / 2, top, Math.max(0, w * e.hp / e.max), 5, 2); c.fill(); }
  }

  function draw() {
    const c = ctx, t = G.time;
    c.save();
    if (G.shake > 0) c.translate(rnd(-1, 1) * 7 * G.shake, rnd(-1, 1) * 7 * G.shake);
    c.drawImage(bg, 0, 0, W, HH);
    c.translate(0, OFF);
    // moving water lines and fireflies
    c.strokeStyle = "rgba(190,240,230,.16)"; c.lineWidth = 2;
    for (let i = 0; i < 6; i++) { const y = SHORE_Y + 12 + i * 22; c.beginPath(); for (let x = 236; x <= W; x += 16) c.lineTo(x, y + Math.sin(x * 0.05 + t * 1.4 + i) * 2); c.stroke(); }
    for (let i = 0; i < 8; i++) { const x = 250 + ((i * 71 + t * 12) % (W - 250)), y = 170 + Math.sin(t * 1.2 + i) * 30 + i * 9; c.fillStyle = `rgba(220,255,150,${0.35 + 0.35 * Math.sin(t * 3 + i)})`; c.beginPath(); c.arc(x, y, 2.2, 0, TAU); c.fill(); }
    drawLantern(c, t);
    if (G.cabin.hitT > 0) { c.fillStyle = "rgba(255,60,60,.16)"; c.fillRect(0, 60, 250, 420); }
    const list = G.enemies.slice().sort((a, b) => (ENEMY[a.type].air ? 1 : 0) - (ENEMY[b.type].air ? 1 : 0) || a.y - b.y);
    for (const e of list) drawEnemy(c, e);
    drawRanger(c);
    if (G.shield.on > 0) { const a = 0.3 + 0.12 * Math.sin(t * 10); c.fillStyle = `rgba(110,190,255,${a * .5})`; c.strokeStyle = `rgba(150,210,255,${a + .4})`; c.lineWidth = 5; c.beginPath(); c.ellipse(118, 250, 150, 220, 0, -1.25, 1.25); c.fill(); c.stroke(); }
    for (const s of G.shots) {
      if (s.kind === "grenade") { c.save(); c.translate(s.x, s.y); c.rotate(s.spin); c.beginPath(); c.ellipse(0, 0, 7, 8, 0, 0, TAU); ink(c, "#4f8a2e", "#1b1220", 2); c.restore(); }
      else if (s.kind === "rocket") { c.save(); c.translate(s.x, s.y); c.rotate(Math.atan2(s.vy, s.vx)); rr(c, -14, -4, 22, 8, 4); ink(c, "#e8ecf2", "#1b1220", 1.5); c.beginPath(); c.moveTo(8, -4); c.lineTo(15, 0); c.lineTo(8, 4); c.fillStyle = "#d23a3a"; c.fill(); c.fillStyle = "#ffb347"; c.beginPath(); c.arc(-16, 0, 4 + Math.random() * 2, 0, TAU); c.fill(); c.restore(); }
      else { c.strokeStyle = "#fff3b0"; c.lineWidth = s.weapon === "shotgun" ? 2.5 : 3.5; c.beginPath(); c.moveTo(s.x, s.y); c.lineTo(s.x - s.vx * .02, s.y - s.vy * .02); c.stroke(); }
    }
    for (const g of G.goo) { c.beginPath(); c.arc(g.x, g.y, 8, 0, TAU); ink(c, "#8af06a", "#2f7a22", 2); }
    for (const f of G.fx) {
      const k = f.t / f.life;
      if (f.kind === "flash") { c.fillStyle = `rgba(255,240,160,${1 - k})`; c.beginPath(); c.arc(f.x, f.y, 12 * (1 - k) + 5, 0, TAU); c.fill(); }
      else if (f.kind === "boom") { c.fillStyle = `rgba(255,160,50,${0.85 * (1 - k)})`; c.beginPath(); c.arc(f.x, f.y, f.r * (0.35 + k), 0, TAU); c.fill(); c.fillStyle = `rgba(255,240,180,${1 - k})`; c.beginPath(); c.arc(f.x, f.y, f.r * 0.4 * (1 - k), 0, TAU); c.fill(); c.strokeStyle = `rgba(255,250,210,${1 - k})`; c.lineWidth = 5 * (1 - k) + 1; c.beginPath(); c.arc(f.x, f.y, f.r * (0.5 + 0.8 * k), 0, TAU); c.stroke(); }
      else if (f.kind === "drop") { c.fillStyle = `rgba(190,240,255,${1 - k})`; c.beginPath(); c.arc(f.x, f.y, 3, 0, TAU); c.fill(); }
      else if (f.kind === "smoke") { c.fillStyle = `rgba(200,200,200,${0.4 * (1 - k)})`; c.beginPath(); c.arc(f.x, f.y, 4 + 8 * k, 0, TAU); c.fill(); }
      else if (f.kind === "splat") { c.fillStyle = `rgba(138,240,106,${1 - k})`; c.beginPath(); c.arc(f.x, f.y, 8 + 18 * k, 0, TAU); c.fill(); }
    }
    for (const d of G.drops) {
      if (d.kind === "coin") { c.beginPath(); c.arc(d.x, d.y, 8, 0, TAU); ink(c, "#ffd23a", "#a8741a", 2.5); c.fillStyle = "#a86a00"; c.font = "900 10px system-ui"; c.textAlign = "center"; c.fillText("S", d.x, d.y + 3.5); }
      else { c.beginPath(); c.moveTo(d.x, d.y - 10); c.lineTo(d.x + 7, d.y); c.lineTo(d.x, d.y + 10); c.lineTo(d.x - 7, d.y); c.closePath(); ink(c, "#b06cff", "#3a1f6e", 2); }
    }
    c.font = "900 18px system-ui,sans-serif"; c.textAlign = "center";
    for (const f of G.floats) { c.globalAlpha = 1 - f.t / 0.9; c.lineWidth = 4; c.strokeStyle = "#1b1220"; c.strokeText(f.text, f.x, f.y - f.t * 36); c.fillStyle = f.col; c.fillText(f.text, f.x, f.y - f.t * 36); c.globalAlpha = 1; }
    if (G.state === "play" || G.state === "between") {
      const col = G.armed === "grenade" ? "#8af06a" : G.armed === "rocket" ? "#ff9a5a" : "rgba(255,255,255,.9)";
      c.strokeStyle = col; c.lineWidth = 2.5; c.beginPath(); c.arc(input.x, input.y, 13, 0, TAU); c.moveTo(input.x - 20, input.y); c.lineTo(input.x - 7, input.y); c.moveTo(input.x + 7, input.y); c.lineTo(input.x + 20, input.y); c.moveTo(input.x, input.y - 20); c.lineTo(input.x, input.y - 7); c.moveTo(input.x, input.y + 7); c.lineTo(input.x, input.y + 20); c.stroke();
      if (G.armed === "grenade" || G.armed === "rocket") { c.setLineDash([5, 6]); c.beginPath(); c.arc(input.x, input.y, G.armed === "grenade" ? GRENADE.blast : ROCKET.blast, 0, TAU); c.stroke(); c.setLineDash([]); }
    }
    c.restore();
  }

  // ---------------------------------------------------------------- loop, layout, input
  function frame(ts) {
    raf = requestAnimationFrame(frame);
    if (!lastT) lastT = ts;
    const dt = Math.min(0.1, (ts - lastT) / 1000); lastT = ts;
    acc += dt * speed; let n = 0;
    while (acc >= STEP && n < 240) { step(STEP); acc -= STEP; n++; }
    draw();
  }
  function layout() {
    if (!root) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const ww = vw > vh ? Math.round(clamp(H * vw / vh, 540, 1300)) : 540;
    const hh = vh > vw ? Math.round(clamp(540 * vh / vw, H, 1300)) : H;
    if (hh !== HH || ww !== W || !bg) { W = ww; HH = hh; OFF = Math.round((HH - H) * 0.42); stage.style.width = W + "px"; stage.style.height = HH + "px"; buildBackground(); }
    const k = Math.min(vw / W, vh / HH);
    stage.style.transform = `scale(${k})`;
    const scale = Math.max(1, Math.min(3, k * (window.devicePixelRatio || 1)));
    const pw = Math.round(W * scale), ph = Math.round(HH * scale);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    ctx.setTransform(pw / W, 0, 0, ph / HH, 0, 0);
  }
  function toWorld(ev) { const r = canvas.getBoundingClientRect(); return { x: (ev.clientX - r.left) * W / r.width, y: (ev.clientY - r.top) * HH / r.height - OFF }; }
  function setFire(on) { input.down = on; const f = document.getElementById("sdFire"); if (f) f.classList.toggle("on", on); }
  function bindInput() {
    canvas.addEventListener("pointerdown", (ev) => { ev.preventDefault(); const p = toWorld(ev); input.x = p.x; input.y = p.y; setFire(true); try { canvas.setPointerCapture(ev.pointerId); } catch (e) {} if (G.state === "play" || G.state === "between") fire(); });
    canvas.addEventListener("pointermove", (ev) => { const p = toWorld(ev); input.x = p.x; input.y = p.y; });
    for (const t of ["pointerup", "pointercancel", "lostpointercapture"]) canvas.addEventListener(t, () => setFire(false));
    const fb = document.getElementById("sdFire");
    fb.addEventListener("pointerdown", (ev) => { ev.preventDefault(); setFire(true); try { fb.setPointerCapture(ev.pointerId); } catch (e) {} fire(); });
    for (const t of ["pointerup", "pointercancel", "lostpointercapture"]) fb.addEventListener(t, () => setFire(false));
    root.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-sd]");
      if (b) { const a = b.dataset.sd; if (a === "start" || a === "restart") { newGame(); sheet(""); startWave(1); } else if (a === "resume") { sheet(""); G.state = G.prev || "play"; } else if (a === "exit") close(); return; }
      if (ev.target.closest("#sdPause")) return pause();
      if (G.state !== "play" && G.state !== "between") return;
      if (ev.target.closest("#sdGun")) { if (G.armed) G.armed = null; else G.weapon = G.weapon === "rifle" && G.shells > 0 ? "shotgun" : "rifle"; updateHud(); }
      else if (ev.target.closest("#sdGrenade")) { G.armed = G.armed === "grenade" ? null : (G.grenades > 0 ? "grenade" : null); updateHud(); }
      else if (ev.target.closest("#sdRocket")) { G.armed = G.armed === "rocket" ? null : (G.rockets > 0 ? "rocket" : null); updateHud(); }
      else if (ev.target.closest("#sdShield")) useShield();
    });
    document.addEventListener("keydown", (ev) => { if (!opened) return; if (ev.key === "Escape") { if (G.state === "paused") { sheet(""); G.state = G.prev; } else pause(); } });
    window.addEventListener("resize", layout);
    document.addEventListener("visibilitychange", () => { if (opened && document.hidden) pause(); });
  }

  function open() {
    if (!root) {
      const st = document.createElement("style"); st.textContent = CSS; document.head.appendChild(st);
      root = document.createElement("div"); root.id = "sdRoot"; root.setAttribute("role", "dialog"); root.setAttribute("aria-label", "Swamp Defense");
      root.innerHTML = html(); document.body.appendChild(root);
      stage = document.getElementById("sdStage"); canvas = document.getElementById("sdCanvas"); ctx = canvas.getContext("2d");
      bindInput();
    }
    root.classList.remove("hidden"); opened = true;
    newGame(); layout(); introSheet(); draw();
    lastT = 0; acc = 0; cancelAnimationFrame(raf); raf = requestAnimationFrame(frame);
  }
  function close() {
    if (!root) return;
    opened = false; cancelAnimationFrame(raf); raf = 0; setFire(false);
    root.classList.add("hidden");
    if (typeof window.SwampDefense.onClose === "function") window.SwampDefense.onClose();
  }

  window.SwampDefense = {
    open, close,
    // Test hooks (tests/browser/swamp_defense.py). They only touch this practice run.
    debug: {
      state: () => G && { state: G.state, wave: G.wave, cabin: G.cabin.hp, enemies: G.enemies.map(e => e.type), score: G.stats.score, kills: G.stats.kills, bosses: G.stats.bosses, weapon: G.weapon, shells: G.shells, grenades: G.grenades, rockets: G.rockets, armed: G.armed, shield: { ...G.shield }, queued: G.spawnQ.length },
      speed: (k) => { speed = k; },
      lock: (on) => { locked = !!on; },   // tests: hold the current wave (no spawning, no wave end)
      aim: (x, y) => { input.x = x; input.y = y; },
      hold: (on) => setFire(!!on),
      step: (seconds) => { for (let i = 0; i < Math.round(seconds / STEP); i++) step(STEP); draw(); },
      spawn: (type) => spawn(type),
      wave: (n) => { G.enemies = []; G.goo = []; startWave(n); },
      clear: () => { G.spawnQ = []; for (const e of G.enemies) kill(e); G.enemies = []; },
      hurt: (n) => { G.cabin.hp = Math.max(0, G.cabin.hp - n); },
      plan: wavePlan,
      scene: (opts = {}) => {   // a fixed scene for screenshots
        G.enemies = []; G.spawnQ = []; G.state = "play"; G.wave = opts.wave || 3; G.plan = wavePlan(G.wave); G.stats.score = opts.score || 0;
        for (const [type, x, y] of opts.enemies || []) { spawn(type); const e = G.enemies[G.enemies.length - 1]; e.x = x; e.y = y; e.rise = 1; e.state = "swim"; if (ENEMY[type].air) e.baseY = y; }
        input.x = opts.aimX || 330; input.y = opts.aimY || 330; G.hero.aim = clamp(Math.atan2(input.y - GUN.y, input.x - GUN.x), -0.9, 0.75);
        document.getElementById("sdBanner").hidden = true; G.bannerT = 0; updateHud(); draw();
      }
    }
  };
})();
