
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const { createClient } = require("@supabase/supabase-js");
const { Chess } = require("chess.js");

const app = express();
app.use(cors());
app.use(express.json({ limit: "50kb" }));

const PORT = process.env.PORT || 3000;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error(
    "SUPABASE_URL va SUPABASE_SERVICE_ROLE_KEY .env faylida bo‘lishi kerak."
  );
}

const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY
);

function makeCode() {
  return crypto.randomBytes(4).toString("hex").toUpperCase();
}

function validPlayerId(id) {
  return typeof id === "string" &&
    id.length >= 1 &&
    id.length <= 100;
}

function validCode(code) {
  return typeof code === "string" &&
    /^[A-Z0-9]{4,12}$/.test(code.toUpperCase());
}

async function getRoom(code) {
  const { data, error } = await supabase
    .from("chess_rooms")
    .select("*")
    .eq("code", code.toUpperCase())
    .maybeSingle();

  if (error) throw error;
  return data;
}

async function getMoves(code) {
  const { data, error } = await supabase
    .from("chess_moves")
    .select("*")
    .eq("room_code", code)
    .order("ply", { ascending: true });

  if (error) throw error;
  return data || [];
}

function publicRoom(room) {
  return {
    code: room.code,
    status: room.status,
    fen: room.fen,
    turn: room.turn,
    white_player: room.white_player,
    black_player: room.black_player,
    winner: room.winner,
    result: room.result
  };
}

app.get("/", (req, res) => {
  res.json({
    name: "UZB CHESS Server",
    status: "online",
    version: "1.0.0"
  });
});

app.get("/health", (req, res) => {
  res.json({ ok: true });
});

// 1. Yangi xona yaratish
app.post("/api/rooms", async (req, res) => {
  try {
    const { playerId } = req.body;

    if (!validPlayerId(playerId)) {
      return res.status(400).json({
        error: "playerId noto‘g‘ri."
      });
    }

    let room;
    let error;

    for (let i = 0; i < 5; i++) {
      const code = makeCode();
      const result = await supabase
        .from("chess_rooms")
        .insert({
          code,
          status: "waiting",
          fen: new Chess().fen(),
          turn: "w",
          white_player: playerId,
          black_player: null,
          winner: null,
          result: null
        })
        .select()
        .single();

      room = result.data;
      error = result.error;

      if (!error) break;

      if (error.code !== "23505") throw error;
    }

    if (!room) throw error || new Error("Xona yaratilmadi.");

    res.status(201).json({
      message: "Xona yaratildi.",
      room: publicRoom(room),
      color: "white"
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Xona yaratishda xato." });
  }
});

// 2. Xona kodi orqali qo‘shilish
app.post("/api/rooms/join", async (req, res) => {
  try {
    const { code, playerId } = req.body;

    if (!validCode(code) || !validPlayerId(playerId)) {
      return res.status(400).json({
        error: "Xona kodi yoki playerId noto‘g‘ri."
      });
    }

    const room = await getRoom(code);

    if (!room) {
      return res.status(404).json({
        error: "Bunday xona topilmadi."
      });
    }

    if (room.white_player === playerId) {
      return res.json({
        room: publicRoom(room),
        color: "white"
      });
    }

    if (room.black_player === playerId) {
      return res.json({
        room: publicRoom(room),
        color: "black"
      });
    }

    if (room.status !== "waiting" || room.black_player) {
      return res.status(409).json({
        error: "Xona to‘la yoki o‘yin boshlangan."
      });
    }

    // Shartli yangilash: xona hali ham bo‘sh bo‘lishi kerak.
    const { data, error } = await supabase
      .from("chess_rooms")
      .update({
        black_player: playerId,
        status: "playing"
      })
      .eq("code", room.code)
      .eq("status", "waiting")
      .is("black_player", null)
      .select()
      .maybeSingle();

    if (error) throw error;

    if (!data) {
      return res.status(409).json({
        error: "Bu xonaga boshqa o‘yinchi qo‘shilib bo‘ldi."
      });
    }

    res.json({
      message: "Xonaga muvaffaqiyatli qo‘shildingiz.",
      room: publicRoom(data),
      color: "black"
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Xonaga qo‘shilishda xato." });
  }
});

// 3. Tasodifiy raqib topish
app.post("/api/random", async (req, res) => {
  try {
    const { playerId } = req.body;

    if (!validPlayerId(playerId)) {
      return res.status(400).json({
        error: "playerId noto‘g‘ri."
      });
    }

    const { data: waiting, error } = await supabase
      .from("chess_rooms")
      .select("*")
      .eq("status", "waiting")
      .is("black_player", null)
      .neq("white_player", playerId)
      .order("created_at", { ascending: true })
      .limit(20);

    if (error) throw error;

    for (const room of waiting || []) {
      const { data, error: joinError } = await supabase
        .from("chess_rooms")
        .update({
          black_player: playerId,
          status: "playing"
        })
        .eq("code", room.code)
        .eq("status", "waiting")
        .is("black_player", null)
        .select()
        .maybeSingle();

      if (joinError) throw joinError;

      if (data) {
        return res.json({
          matched: true,
          room: publicRoom(data),
          color: "black"
        });
      }
    }

    // Kutish uchun yangi xona ochiladi.
    const code = makeCode();
    const { data: created, error: createError } =
      await supabase
        .from("chess_rooms")
        .insert({
          code,
          status: "waiting",
          fen: new Chess().fen(),
          turn: "w",
          white_player: playerId,
          black_player: null,
          winner: null,
          result: null
        })
        .select()
        .single();

    if (createError) throw createError;

    res.status(201).json({
      matched: false,
      message: "Raqib kutilmoqda.",
      room: publicRoom(created),
      color: "white"
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Raqib qidirishda xato." });
  }
});

// 4. Xona va yurishlar holatini olish
app.get("/api/rooms/:code", async (req, res) => {
  try {
    const code = req.params.code.toUpperCase();

    if (!validCode(code)) {
      return res.status(400).json({ error: "Kod noto‘g‘ri." });
    }

    const room = await getRoom(code);

    if (!room) {
      return res.status(404).json({ error: "Xona topilmadi." });
    }

    const moves = await getMoves(code);

    res.json({
      room: publicRoom(room),
      moves: moves.map(m => ({
        ply: m.ply,
        from: m.from_sq,
        to: m.to_sq,
        promotion: m.promotion,
        san: m.san,
        fen: m.fen,
        playerId: m.player_id
      }))
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Holatni olishda xato." });
  }
});

// 5. Shaxmat yurishini bajarish
app.post("/api/rooms/:code/moves", async (req, res) => {
  try {
    const code = req.params.code.toUpperCase();
    const { playerId, from, to, promotion } = req.body;

    if (
      !validCode(code) ||
      !validPlayerId(playerId) ||
      !/^[a-h][1-8]$/.test(from || "") ||
      !/^[a-h][1-8]$/.test(to || "") ||
      (promotion !== undefined &&
        !["q", "r", "b", "n"].includes(promotion))
    ) {
      return res.status(400).json({
        error: "Yurish ma’lumotlari noto‘g‘ri."
      });
    }

    const room = await getRoom(code);

    if (!room) {
      return res.status(404).json({ error: "Xona topilmadi." });
    }

    if (room.status !== "playing") {
      return res.status(409).json({
        error: "O‘yin hali boshlanmagan yoki tugagan."
      });
    }

    const color =
      room.white_player === playerId ? "w" :
      room.black_player === playerId ? "b" : null;

    if (!color) {
      return res.status(403).json({
        error: "Siz bu xonaning o‘yinchisi emassiz."
      });
    }

    if (room.turn !== color) {
      return res.status(409).json({
        error: "Hozir sizning navbatingiz emas."
      });
    }

    const moves = await getMoves(code);
    const chess = new Chess(room.fen);

    const move = chess.move({
      from,
      to,
      ...(promotion ? { promotion } : {})
    });

    if (!move) {
      return res.status(400).json({
        error: "Bu yurish mumkin emas."
      });
    }

    const nextStatus = chess.isGameOver() ? "finished" : "playing";
    const result = chess.isCheckmate()
      ? (color === "w" ? "white_wins" : "black_wins")
      : chess.isDraw()
      ? "draw"
      : null;

    const nextRoom = {
      fen: chess.fen(),
      turn: chess.turn(),
      status: nextStatus,
      winner: result && result !== "draw" ? color : null,
      result
    };

    // Eski FEN bilan shartli yangilash eskirgan yurishlarni
    // qayta yozish xavfini kamaytiradi.
    const { data: updated, error: updateError } =
      await supabase
        .from("chess_rooms")
        .update(nextRoom)
        .eq("code", code)
        .eq("fen", room.fen)
        .eq("turn", color)
        .eq("status", "playing")
        .select()
        .maybeSingle();

    if (updateError) throw updateError;

    if (!updated) {
      return res.status(409).json({
        error: "O‘yin holati o‘zgardi. Holatni yangilang."
      });
    }

    const { error: moveError } = await supabase
      .from("chess_moves")
      .insert({
        room_code: code,
        ply: moves.length + 1,
        from_sq: move.from,
        to_sq: move.to,
        promotion: move.promotion || null,
        san: move.san,
        fen: chess.fen(),
        player_id: playerId
      });

    if (moveError) {
      console.error("Yurish tarixiga yozilmadi:", moveError);
      return res.status(500).json({
        error: "Yurish bajarildi, ammo tarixni saqlashda xato. Holatni yangilang."
      });
    }

    res.json({
      message: "Yurish bajarildi.",
      move: {
        from: move.from,
        to: move.to,
        san: move.san,
        fen: chess.fen()
      },
      room: publicRoom(updated),
      gameOver: chess.isGameOver()
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Yurishni bajarishda xato." });
  }
});

// Xatolarni bir joyda qaytarish
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Serverda kutilmagan xato." });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`UZB CHESS server: http://localhost:${PORT}`);
});
