// SAVO LEGENDS - Game Logic

const SAVO_GAME = {
  player: {
    level: 1,
    xp: 0,
    wins: 0,
    hp: 1000,
    maxHp: 1000
  },

  heroes: {
    Zarion: {
      element: "Fire",
      attack: 35,
      defense: 20,
      magic: 25,
      speed: 20,
      skill: "King's Strike",
      damage: 230
    },

    Aquaria: {
      element: "Water",
      attack: 20,
      defense: 20,
      magic: 35,
      speed: 25
    },

    Terrak: {
      element: "Earth",
      attack: 20,
      defense: 40,
      magic: 20,
      speed: 20
    },

    Zephir: {
      element: "Air",
      attack: 25,
      defense: 15,
      magic: 20,
      speed: 40
    }
  }
};

function SAVO_addXP(amount) {
  SAVO_GAME.player.xp += amount;

  while (SAVO_GAME.player.xp >= 100) {
    SAVO_GAME.player.xp -= 100;
    SAVO_GAME.player.level++;
  }

  return SAVO_GAME.player;
}

function SAVO_attack(enemy) {
  const damage = 100;
  enemy.hp = Math.max(0, enemy.hp - damage);
  SAVO_addXP(10);
  return enemy;
}

function SAVO_defend() {
  return 50;
}

function SAVO_specialSkill(enemy) {
  enemy.hp = Math.max(0, enemy.hp - 230);
  SAVO_addXP(20);
  return enemy;
}

console.log("SAVO LEGENDS Game Logic Loaded!");
