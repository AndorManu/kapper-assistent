// Shop assistant engine: answers only from the shop's own facts (a JSON file).
// No LLM, no guessing: an unknown fact is handed to a person. Runs in the browser,
// in a Cloudflare Worker and in Node (ES module, no dependencies).

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const DAY_NL = { sun: "zondag", mon: "maandag", tue: "dinsdag", wed: "woensdag", thu: "donderdag", fri: "vrijdag", sat: "zaterdag" };
const DAY_WORDS = {
  mon: ["maandag", "ma", "monday", "mon"], tue: ["dinsdag", "di", "tuesday", "tue"],
  wed: ["woensdag", "wo", "wednesday", "wed"], thu: ["donderdag", "do", "thursday", "thu"],
  fri: ["vrijdag", "vr", "vrij", "friday", "fri"], sat: ["zaterdag", "za", "saturday", "sat"],
  sun: ["zondag", "zo", "sunday", "sun"],
};

const INTENTS = [
  { id: "human", words: ["medewerker", "mens", "persoon", "iemand spreken", "bellen", "bel", "telefoon", "nummer", "eigenaar", "human", "person", "call me"] },
  { id: "cancel", words: ["annuleren", "annuleer", "afzeggen", "verzetten", "verplaatsen", "kan niet komen", "cancel", "reschedule", "no show", "noshow", "geld terug", "refund"] },
  { id: "late", words: ["te laat", "later", "vertraging", "file", "running late", "late"] },
  { id: "walkin", words: ["zonder afspraak", "binnenlopen", "inlopen", "walk in", "walkin", "langskomen zonder", "gewoon langs"] },
  { id: "book", words: ["afspraak", "boeken", "boek", "reserveren", "reservering", "plek", "plekje", "tijd vrij", "vrij", "beschikbaar", "plannen", "book", "booking", "appointment", "slot", "available"] },
  { id: "price", words: ["prijs", "prijzen", "kost", "kosten", "tarief", "tarieven", "hoeveel", "euro", "duur?", "price", "prices", "cost", "how much"] },
  { id: "duration", words: ["hoe lang", "duurt", "minuten", "how long", "duration"] },
  { id: "hours", words: ["open", "geopend", "openingstijden", "openingstijd", "dicht", "gesloten", "tijden", "hoe laat", "tot hoe laat", "hours", "closed", "opening"] },
  { id: "address", words: ["adres", "waar", "locatie", "route", "zitten jullie", "where", "address", "location", "tram", "bus", "trein", "ov", "metro", "parkeren", "parkeer", "auto", "parking"] },
  { id: "payment", words: ["pin", "pinnen", "contant", "cash", "betalen", "betaal", "tikkie", "creditcard", "pay", "card"] },
  { id: "extra_hairsystems", words: ["hairsystem", "hairsystems", "haarsysteem", "dun haar", "dunner", "kaal worden", "haaruitval", "thinning"] },
  { id: "thanks", words: ["dank", "bedankt", "thanks", "thank you", "top", "super", "fijn", "oke", "ok", "👍"] },
  { id: "greet", words: ["hoi", "hallo", "hey", "hi", "hello", "goedemorgen", "goedemiddag", "goedenavond", "yo", "salam", "selam"] },
];

export function normalize(s) {
  return " " + String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9€👍 ]+/g, " ").replace(/\s+/g, " ").trim() + " ";
}
const has = (t, w) => t.includes(" " + normalize(w).trim() + " ");

function eur(n) { return "€" + n.toFixed(2).replace(".", ","); }
function toMin(hhmm) { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; }

// Local time in Amsterdam for a Date, without libraries.
export function amsterdamNow(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const get = (k) => parts.find((p) => p.type === k).value;
  const day = get("weekday").slice(0, 3).toLowerCase();
  return { day, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

function hoursLine(shop, day, now) {
  const h = shop.hours[day];
  const rel = now && day === now.day ? "Vandaag (" + DAY_NL[day] + ")" : now && day === DAYS[(DAYS.indexOf(now.day) + 1) % 7] ? "Morgen (" + DAY_NL[day] + ")" : cap(DAY_NL[day]);
  return h ? `${rel} open van ${h[0]} tot ${h[1]}` : `${rel} zijn we dicht`;
}
const cap = (s) => s[0].toUpperCase() + s.slice(1);

function weekHours(shop) {
  // Group equal consecutive days, starting Monday.
  const order = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  const groups = [];
  for (const d of order) {
    const key = JSON.stringify(shop.hours[d]);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.days.push(d); else groups.push({ key, days: [d], h: shop.hours[d] });
  }
  return groups.map((g) => {
    const name = g.days.length > 2 ? `${DAY_NL[g.days[0]]} t/m ${DAY_NL[g.days.at(-1)]}` : g.days.map((d) => DAY_NL[d]).join(" en ");
    return `${cap(name)}: ${g.h ? `${g.h[0]} tot ${g.h[1]}` : "dicht"}`;
  }).join("\n");
}

function openStatus(shop, now) {
  const h = shop.hours[now.day];
  if (h && now.minutes >= toMin(h[0]) && now.minutes < toMin(h[1])) return `Nu open, tot ${h[1]}.`;
  // find next opening
  const start = DAYS.indexOf(now.day);
  for (let i = 0; i < 8; i++) {
    const d = DAYS[(start + i) % 7];
    const hh = shop.hours[d];
    if (!hh) continue;
    if (i === 0 && now.minutes < toMin(hh[0])) return `Nu dicht. Vandaag open vanaf ${hh[0]}.`;
    if (i === 0) continue;
    const when = i === 1 ? "morgen" : DAY_NL[d];
    return `Nu dicht. We zijn ${when} weer open, vanaf ${hh[0]}.`;
  }
  return "";
}

function findDays(t, now) {
  const out = [];
  if (has(t, "vandaag") || has(t, "today") || has(t, "nu") || has(t, "now")) out.push(now.day);
  if (has(t, "morgen") || has(t, "tomorrow")) out.push(DAYS[(DAYS.indexOf(now.day) + 1) % 7]);
  if (has(t, "weekend")) out.push("sat", "sun");
  for (const [d, ws] of Object.entries(DAY_WORDS)) {
    // two-letter abbreviations only count next to a day-ish word, else "do" / "za" false positives are rare but "ma" is common
    const long = ws.filter((w) => w.length > 3);
    if (long.some((w) => has(t, w)) || (ws.some((w) => w.length <= 3 && has(t, w)) && /( op | om | open | dicht |\?)/.test(t))) out.push(d);
  }
  return [...new Set(out)];
}

function findServices(shop, t) {
  // Longest phrase first, so "premium haircut" beats "haircut".
  const hits = [];
  for (const s of shop.services) for (const w of s.words) if (has(t, w)) hits.push({ s, len: w.length });
  hits.sort((a, b) => b.len - a.len);
  const picked = [];
  for (const h of hits) if (!picked.includes(h.s)) picked.push(h.s);
  // "premium haircut" also contains "haircut": drop the plain cut when a premium cut matched
  if (picked.some((s) => s.key === "premiumcut")) return picked.filter((s) => s.key !== "knippen" && s.key !== "premium");
  return picked;
}

function detect(t) {
  const found = [];
  for (const it of INTENTS) {
    const score = it.words.filter((w) => has(t, w)).length;
    if (score) found.push({ id: it.id, score });
  }
  return found;
}

function handoff(shop, why) {
  return { text: `${why}Ik zet je vraag door naar ${shop.handoffTo}. Ze knippen nu misschien, dus het antwoord komt tussen twee klanten door, meestal binnen een paar uur.`, handoff: true };
}

function bookLine(shop) {
  return `Boeken kan hier, je ziet meteen welke tijden nog vrij zijn:\n${shop.bookingUrl}`;
}

export function intro(shop) {
  return `Hoi! Dit is de automatische assistent van ${shop.name}. Ik weet de prijzen, openingstijden en hoe je boekt. Voor al het andere geef ik je bericht door aan ${shop.handoffTo}.\n\nWaar kan ik je mee helpen?`;
}

export const QUICK = ["Wat kost knippen?", "Zijn jullie zaterdag open?", "Kan ik zonder afspraak langs?", "Afspraak maken", "Waar zitten jullie?"];

export function reply(shop, message, opts = {}) {
  const now = opts.now ? amsterdamNow(opts.now) : amsterdamNow();
  const t = normalize(message);
  let intents = detect(t);
  const services = findServices(shop, t);
  const days = findDays(t, now);
  const ids = new Set(intents.map((i) => i.id));

  // A barber by name ("is Hasan er morgen?"): the rota is not in the facts, so a person answers.
  const staff = (shop.staffNames || []).find((n) => has(t, n));
  if (staff) { ids.delete("greet"); ids.add("human"); if (days.length) ids.add("hours"); }
  // Day words alone ("en zaterdag?") mean hours.
  if (!ids.size && days.length) ids.add("hours");
  // A service alone ("baard?") means price.
  if (!ids.size && services.length) ids.add("price");
  if (ids.has("duration") && ids.has("price") && !/(kost|prijs|hoeveel|price|cost)/.test(t)) ids.delete("price");
  // "open" next to "afspraak" is about booking, not hours, unless a day is named
  if (ids.has("book") && ids.has("hours") && !days.length && !/(openingstijd|hoe laat|dicht)/.test(t)) ids.delete("hours");
  if (ids.has("walkin")) ids.delete("book");
  if (ids.has("cancel") || ids.has("late")) ids.delete("book");
  if (ids.has("late") && ids.has("cancel")) ids.delete("late");
  if (ids.size > 1) { ids.delete("greet"); ids.delete("thanks"); }

  const parts = [];
  let handed = false;
  const order = ["greet", "hours", "price", "duration", "walkin", "book", "address", "cancel", "late", "payment", "extra_hairsystems", "human", "thanks"];
  for (const id of order) {
    if (!ids.has(id)) continue;
    switch (id) {
      case "greet":
        parts.push(opts.first ? intro(shop) : "Hoi! Waar kan ik je mee helpen? Vraag gerust naar prijzen, openingstijden of een afspraak.");
        break;
      case "hours":
        if (days.length) parts.push(days.map((d) => hoursLine(shop, d, now)).join("\n") + (days.includes(now.day) ? `\n${openStatus(shop, now)}` : ""));
        else parts.push(`${openStatus(shop, now)}\n\nOpeningstijden:\n${weekHours(shop)}`);
        break;
      case "price": {
        if (services.length) {
          const combo = shop.combos?.find((c) => c.keys.every((k) => services.some((s) => s.key === k)) && services.length === c.keys.length);
          const lines = services.map((s) => `${s.name}: ${eur(s.price)} (${s.min} min)`);
          if (combo) lines.push(`Samen in één afspraak: ${eur(combo.price)} (${combo.min} min)`);
          parts.push(lines.join("\n"));
        } else {
          parts.push("Onze prijzen:\n" + shop.services.map((s) => `${s.name}: ${eur(s.price)} (${s.min} min)`).join("\n"));
        }
        break;
      }
      case "duration":
        parts.push((services.length ? services : shop.services).map((s) => `${s.name} duurt ${s.min} minuten.`).join("\n"));
        break;
      case "walkin":
        if (shop.rules.walkIn) parts.push(`${shop.rules.walkIn}\n${shop.bookingUrl}`);
        else { parts.push(handoff(shop, "Dat weet ik niet zeker. ").text); handed = true; }
        break;
      case "book":
        if (services.length && !ids.has("price")) parts.push(services.map((s) => `${s.name}: ${eur(s.price)} (${s.min} min)`).join("\n"));
        parts.push(`${days.length || has(t, "vandaag") ? "Ik kan de agenda zelf niet inzien, dus ik zeg liever niks verkeerds over vrije plekken. " : ""}${bookLine(shop)}`);
        break;
      case "address":
        if (/(parkeer|parkeren|auto|parking)/.test(t) && !shop.rules.parking) { parts.push(`${shop.address}\nRoute: ${shop.mapsUrl}`); const h = handoff(shop, "Over parkeren weet ik niks zeker. "); parts.push(h.text); handed = true; }
        else parts.push(`${shop.address}\nRoute: ${shop.mapsUrl}${/(tram|bus|trein|ov|metro)/.test(t) && shop.transit ? `\n\n${shop.transit}` : ""}`);
        break;
      case "cancel":
        parts.push(shop.rules.noShow); { const h = handoff(shop, ""); parts.push(h.text); handed = true; }
        break;
      case "late":
        if (shop.rules.late) parts.push(shop.rules.late); else { parts.push(handoff(shop, "Vervelend! ").text); handed = true; }
        break;
      case "payment":
        if (shop.rules.payment) parts.push(shop.rules.payment); else { parts.push(handoff(shop, "Hoe je kunt betalen weet ik niet zeker. ").text); handed = true; }
        break;
      case "extra_hairsystems":
        parts.push(shop.extras?.hairsystems || handoff(shop, "").text);
        break;
      case "human":
        parts.push(handoff(shop, staff ? `Wie er op welke dag werkt, weet ik niet zeker. ` : "Goed. ").text); handed = true;
        break;
      case "thanks":
        parts.push("Graag gedaan! Tot snel in de stoel.");
        break;
    }
  }
  const text = parts.filter(Boolean).join("\n\n");
  if (!text) {
    return { text: `Die vraag kan ik niet zeker beantwoorden, dus ik gok niet. ${handoff(shop, "").text}\n\nWat ik wel weet: prijzen, openingstijden, adres en hoe je boekt.`, handoff: true, intents: [] };
  }
  return { text, handoff: handed, intents: [...ids] };
}
