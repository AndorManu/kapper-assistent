// Interactive demo: a chat that runs the real engine, next to the shop's letter board.
// Each answer lights up the board lines it was taken from. Handoffs land on "your phone".
import { reply, intro, QUICK } from "./engine.js";

const eur = (n) => "€" + n.toFixed(2).replace(".", ",");
const DAY = { mon: "MA", tue: "DI", wed: "WO", thu: "DO", fri: "VR", sat: "ZA", sun: "ZO" };
const ORDER = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

export function mountDemo(root, shop, opts = {}) {
  const board = root.querySelector("[data-board]");
  const log = root.querySelector("[data-log]");
  const form = root.querySelector("[data-form]");
  const input = form.querySelector("input");
  const chips = root.querySelector("[data-chips]");
  const inbox = root.querySelector("[data-inbox]");
  const clock = opts.now || null;

  // Letter board: every line has data-src so answers can point at it.
  const rows = [];
  rows.push(`<li class="b-title" data-src="name">${shop.name.toUpperCase()}</li>`);
  for (const s of shop.services) rows.push(`<li data-src="svc:${s.key}"><span>${s.name.toUpperCase()}</span><span>${eur(s.price).replace("€", "€ ")}</span></li>`);
  rows.push(`<li class="b-gap" aria-hidden="true"></li>`);
  for (const d of ORDER) { const h = shop.hours[d]; rows.push(`<li data-src="day:${d}"><span>${DAY[d]}</span><span>${h ? `${h[0]} - ${h[1]}` : "DICHT"}</span></li>`); }
  rows.push(`<li class="b-gap" aria-hidden="true"></li>`);
  if (shop.rules.walkIn) rows.push(`<li data-src="rule:walkin"><span>${shop.rules.walkInLabel || "AFSPRAAK"}</span></li>`);
  rows.push(`<li data-src="book"><span>BOEKEN: ${shop.bookingSystem.toUpperCase()}</span></li>`);
  rows.push(`<li data-src="addr"><span>${shop.address.split(",")[0].toUpperCase()}</span></li>`);
  board.innerHTML = rows.join("");

  function light(sources) {
    board.querySelectorAll(".on").forEach((el) => el.classList.remove("on"));
    for (const s of sources) board.querySelectorAll(`[data-src="${s}"]`).forEach((el) => el.classList.add("on"));
  }

  function sourcesFor(text, r) {
    const out = [];
    for (const s of shop.services) if (text.includes(`${s.name}:`) || text.includes(`${s.name} duurt`)) out.push(`svc:${s.key}`);
    if (r.intents.includes("hours")) {
      const NL = { mon: "maandag", tue: "dinsdag", wed: "woensdag", thu: "donderdag", fri: "vrijdag", sat: "zaterdag", sun: "zondag" };
      const named = ORDER.filter((d) => new RegExp(`\\(${NL[d]}\\)|^${NL[d]} `, "im").test(text));
      for (const d of named.length ? named : ORDER) out.push(`day:${d}`);
    }
    if (text.includes(shop.bookingUrl)) out.push("book");
    if (r.intents.includes("walkin")) out.push("rule:walkin");
    if (text.includes(shop.address)) out.push("addr");
    return out;
  }

  const time = () => new Date().toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" });
  function bubble(who, text, extra = "") {
    const li = document.createElement("li");
    li.className = `msg ${who} ${extra}`;
    const p = document.createElement("p");
    // links clickable, everything else as text (no HTML from input)
    for (const part of text.split(/(https?:\/\/\S+)/)) {
      if (/^https?:\/\//.test(part)) { const a = document.createElement("a"); a.href = part; a.textContent = part.replace(/^https?:\/\//, "").split("?")[0]; a.target = "_blank"; a.rel = "noopener"; p.append(a); }
      else p.append(part);
    }
    const t = document.createElement("time"); t.textContent = time();
    li.append(p, t);
    log.append(li);
    log.scrollTop = log.scrollHeight;
    return li;
  }

  let first = true;
  let busy = false;
  async function ask(q) {
    q = q.trim();
    if (!q || busy) return;
    busy = true; form.querySelector("button").disabled = true;
    bubble("them", q);
    const r = reply(shop, q, { first, now: clock || undefined });
    let text = r.text;
    if (first && !r.intents.includes("greet")) text = `${intro(shop)}\n\n${r.text}`;
    first = false;
    const typing = document.createElement("li");
    typing.className = "msg bot typing"; typing.setAttribute("aria-label", "De assistent typt");
    typing.innerHTML = "<span></span><span></span><span></span>";
    log.append(typing); log.scrollTop = log.scrollHeight;
    await new Promise((res) => setTimeout(res, reduced ? 0 : 650));
    typing.remove();
    bubble("bot", text);
    light(sourcesFor(text, r));
    if (r.handoff && inbox) {
      inbox.hidden = false;
      const li = document.createElement("li");
      li.innerHTML = `<b>Doorgestuurd</b> <time>${time()}</time><span></span>`;
      li.querySelector("span").textContent = `"${q}"`;
      inbox.querySelector("ul").prepend(li);
    }
    busy = false; form.querySelector("button").disabled = false;
  }

  chips.innerHTML = "";
  for (const q of opts.quick || QUICK) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = q;
    b.addEventListener("click", () => ask(q));
    chips.append(b);
  }
  form.addEventListener("submit", (e) => { e.preventDefault(); const q = input.value; input.value = ""; ask(q); });
  return { ask };
}
