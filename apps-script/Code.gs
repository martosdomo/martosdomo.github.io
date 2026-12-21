/* ==========================================================
   Brave Enough vinyl – rendelések (Google Apps Script)
   A „Rendelések” táblázathoz kötött szkript, webalkalmazásként telepítve.
   - doPost: az oldal űrlapja ide küldi a foglalást → új sor a táblázatban,
     visszaigazoló email a vevőnek, értesítő email nekünk
   - onStatusEdit: ha egy sor állapotát „Fizetve”-re állítjuk, a vevő megkapja a fizetés visszaigazolását
   - doGet: az oldal innen kérdezi le, hány példány foglalt
   Telepítés és frissítés: apps-script/README.md
   ========================================================== */

// Az árak és a darabszámok egyezzenek az index.html CONFIG-jával!
const SETTINGS = {
  price: 10000,                       // a kedvezményes ár: az első totalCopies (számozott) példányra, a határidőig (már lejárt)
  laterPrice: 12000,                  // a teljes ár: a határidő után, vagy ha elfogytak a kedvezményes példányok (a mostani ár)
  foxpostFee: 1200,
  homeDeliveryFee: 2500,
  totalCopies: 50,                    // ennyi számozott, kedvezményes példány van
  maxPerOrder: 5,
  deadline: "2026-11-29",             // ezen a napon éjfélig (budapesti idő szerint) kedvezményes az ár; utána is lehet
                                      // foglalni, teljes áron
  listeningPartyDate: "2026-12-22",   // a listening party napja: itt lehet személyesen átvenni a lemezt (a fizetés
                                      // visszaigazolásában); üresen hagyva, vagy ha már elmúlt, egyeztetett átvételt írunk
  listeningPartyVenue: "Beat on the Brat Vinyl & Bar, Budapest, Frankel Leó út 14, 1027",
  listeningPartyVenueUrl: "https://maps.app.goo.gl/JcUQV6U7fDCmNQ4i7",
  listeningPartyUrl: "https://www.facebook.com/events/2371029463650838/",
  holidayShipBy: "2026-12-27",       // eddig a napig: „a két ünnep között adjuk fel, szilveszterre megérkezik”
  holidayEnd: "2027-01-01",          // holidayShipBy után eddig a napig: „az új évben adjuk fel”; utána nincs ünnepi mondat
  paymentDays: 7,                     // ennyi nap van az utalásra (ÁSZF 4. pont)
  beneficiary: "Martos Domonkos",
  iban: "HU46117730540127238700000000",
  revolutUser: "martosd",
  fromAddress: "info@biankahaidu.com", // ha a Gmailben be van állítva küldő címként; különben a Gmail-címről megy, erre a válaszcímmel
  senderName: "biankahaidu",
  notifyTo: "biankahaidu.music@gmail.com",    // ide jön az értesítő minden új foglalásról
  sheetName: "Rendelések",
  timeZone: "Europe/Budapest"
};

// a kulcsok az űrlap „atvetel” rádiógombjainak értékei
const DELIVERY_FEES = {
  "Személyesen Budapesten": 0,
  "Foxpost automata": SETTINGS.foxpostFee,
  "Foxpost házhozszállítás": SETTINGS.homeDeliveryFee
};

// a foglalás állapota az „Állapot” oszlopban; a „Törölve” sorok nem számítanak bele a foglalt példányokba
const STATUS = { reserved: "Foglalva", paid: "Fizetve", cancelled: "Törölve" };

// a táblázat oszlopai, sorrendben
const COLUMNS = [
  ["id", "Rendelésszám"],
  ["created", "Beérkezett"],
  ["status", "Állapot"],
  ["name", "Név"],
  ["email", "Email"],
  ["phone", "Telefon"],
  ["qty", "Darab"],
  ["delivery", "Átvétel"],
  ["foxpost", "Foxpost automata"],
  ["shipping", "Szállítási cím"],
  ["billZip", "Számlázási irsz."],
  ["billCity", "Számlázási település"],
  ["billStreet", "Számlázási cím"],
  ["total", "Végösszeg (Ft)"],
  ["reference", "Közlemény"],
  ["newsletter", "Hírlevél"],
  ["note", "Megjegyzés"],
  ["emailSent", "Visszaigazoló email"],
  ["invoice", "Számla"],
  ["paidSent", "Fizetés visszaigazolva"], // az új oszlopok a végére kerülnek, hogy a meglévő sorok oszlopai ne csússzanak el
  ["source", "Forrás"]                    // honnan érkezett a vevő (a link utm_ címkéi vagy az előző oldal), csak nekünk
];
const COL = Object.fromEntries(COLUMNS.map(([key], i) => [key, i + 1]));  // 1-től számozva

const MONTHS = ["január", "február", "március", "április", "május", "június",
  "július", "augusztus", "szeptember", "október", "november", "december"];


/* ---------- webalkalmazás ---------- */

function doGet() {
  return json_({ ok: true, reserved: cachedReserved_(), totalCopies: SETTINGS.totalCopies });
}

function doPost(e) {
  const p = (e && e.parameter) || {};
  if (p._gotcha) return json_({ ok: true });  // a rejtett mezőt csak a robotok töltik ki: úgy teszünk, mintha sikerült volna

  let order;
  try {
    order = parseOrder_(p);
  } catch (err) {
    return json_({ ok: false, error: "invalid", message: err.message });
  }

  // egyszerre csak egy foglalás kerülhet be, hogy a rendelésszámok ne ütközzenek
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let row;
  try {
    const sheet = sheet_();
    const reserved = countReserved_(sheet);
    priceOrder_(order, reserved);

    const props = PropertiesService.getScriptProperties();
    const n = Number(props.getProperty("lastOrder") || 0) + 1;
    props.setProperty("lastOrder", String(n));
    order.id = "BE-" + String(n).padStart(3, "0");
    order.reference = `Brave Enough vinyl – ${order.name}`;  // az oldal ugyanezt mutatja, még mielőtt a rendelésszám megvan
    order.created = new Date();
    order.status = STATUS.reserved;

    sheet.appendRow(COLUMNS.map(([key]) => cell_(order[key])));
    SpreadsheetApp.flush();
    row = sheet.getLastRow();
    CacheService.getScriptCache().put("reserved", String(reserved + order.qty), 60);
  } finally {
    lock.releaseLock();
  }

  // a foglalás már mentve van; ha egy email nem megy ki, azt a táblázatban jelezzük
  let sent;
  try {
    send_(order.email, confirmationMail_(order));
    sent = stamp_();
  } catch (err) {
    sent = "HIBA: " + err.message;
  }
  try {
    send_(SETTINGS.notifyTo, notificationMail_(order), { replyTo: order.email });
  } catch (err) {
    sent += " (értesítő: HIBA – " + err.message + ")";
  }
  sheet_().getRange(row, COL.emailSent).setValue(sent);

  return json_({ ok: true, orderId: order.id, reference: order.reference, total: order.total });
}

// a táblázat kézi szerkesztése (pl. „Törölve” állapot) után az oldal azonnal friss darabszámot kapjon
function onEdit(e) {
  if (e && e.range.getSheet().getName() === SETTINGS.sheetName) CacheService.getScriptCache().remove("reserved");
}

// ha egy sor állapota „Fizetve” lesz, a vevő emailt kap a befizetésről. Az egyszerű onEdit nem küldhet emailt,
// ezért ezt a setup telepíti külön (telepíthető) triggerként. Soronként csak egyszer megy ki: az időpontot a
// „Fizetés visszaigazolva” oszlopba írjuk, és ha az nem üres (vagy nem HIBA), többet nem küldjük.
function onStatusEdit(e) {
  if (!e || e.range.getSheet().getName() !== SETTINGS.sheetName) return;
  const r = e.range, first = Math.max(r.getRow(), 2), last = r.getLastRow();
  if (last < first || r.getColumn() > COL.status || r.getLastColumn() < COL.status) return;

  // két gyors egymás utáni szerkesztés se küldje el kétszer
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = r.getSheet();
    sheet.getRange(first, 1, last - first + 1, COLUMNS.length).getValues().forEach((values, i) => {
      const o = Object.fromEntries(COLUMNS.map(([key], j) => [key, values[j]]));
      if (o.status !== STATUS.paid || (o.paidSent && !String(o.paidSent).startsWith("HIBA"))) return;
      let sent;
      try {
        send_(o.email, paidMail_(o));
        sent = stamp_();
      } catch (err) {
        sent = "HIBA: " + err.message;
      }
      sheet.getRange(first + i, COL.paidSent).setValue(sent);
    });
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}


/* ---------- foglalás ---------- */

function parseOrder_(p) {
  const s = key => String(p[key] || "").trim().slice(0, 500);
  const o = {
    name: s("nev"),
    email: s("email"),
    phone: s("telefon"),
    billZip: s("szamlazasi_irsz"),
    billCity: s("szamlazasi_telepules"),
    billStreet: s("szamlazasi_cim"),
    qty: parseInt(p.darab, 10),
    delivery: s("atvetel"),
    foxpost: s("foxpost_automata"),
    shipping: "",
    note: s("megjegyzes"),
    newsletter: p.hirlevel === "igen" ? "igen" : "nem",
    source: s("forras").slice(0, 200) || "ismeretlen"
  };
  if (!o.name) throw new Error("Add meg a neved.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(o.email)) throw new Error("Az email cím nem tűnik helyesnek.");
  if (!o.billZip || !o.billCity || !o.billStreet) throw new Error("Add meg a teljes számlázási címet.");
  if (!(o.qty >= 1 && o.qty <= SETTINGS.maxPerOrder)) throw new Error(`Egy foglalásban 1–${SETTINGS.maxPerOrder} lemez rendelhető.`);
  if (!(o.delivery in DELIVERY_FEES)) throw new Error("Válassz átvételi módot.");
  if (p.aszf !== "igen") throw new Error("Az ÁSZF és az adatkezelési tájékoztató elfogadása kötelező.");

  const foxpost = o.delivery === "Foxpost automata", home = o.delivery === "Foxpost házhozszállítás";
  if ((foxpost || home) && !o.phone) throw new Error("A Foxpost-értesítéshez add meg a telefonszámod.");
  if (foxpost && !o.foxpost) throw new Error("Válaszd ki a Foxpost automatát.");
  if (!foxpost) o.foxpost = "";
  if (home) {
    // ha a szállítási cím megegyezik a számlázásival, az oldal nem küldi el külön
    const zip = s("szallitasi_irsz"), city = s("szallitasi_telepules"), street = s("szallitasi_cim");
    o.shipping = zip && city && street ? `${zip} ${city}, ${street}` : billingAddress_(o) + " (= számlázási)";
  }
  return o;
}

// az első totalCopies példány kedvezményes, utána a későbbi ár; egy rendelés át is lóghat a határon
// a határidőig az első totalCopies példány kedvezményes (egy rendelés át is lóghat a határon), utána minden teljes áron
function priceOrder_(o, reserved) {
  const discountLeft = today_() > SETTINGS.deadline ? 0 : SETTINGS.totalCopies - reserved;
  const cheap = Math.max(0, Math.min(o.qty, discountLeft)), full = o.qty - cheap;
  const fee = DELIVERY_FEES[o.delivery];
  o.total = cheap * SETTINGS.price + full * SETTINGS.laterPrice + fee;
  o.priceNote = [cheap && `${cheap} db × ${ft_(SETTINGS.price)}`, full && `${full} db × ${ft_(SETTINGS.laterPrice)}`,
    fee && `szállítás ${ft_(fee)}`].filter(Boolean).join(" + ");
}

function countReserved_(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  return sheet.getRange(2, 1, last - 1, COLUMNS.length).getValues().reduce((n, r) =>
    r[COL.status - 1] === STATUS.cancelled ? n : n + (Number(r[COL.qty - 1]) || 0), 0);
}

// az oldal minden betöltéskor lekérdezi; egy percig gyorsítótárból válaszolunk
function cachedReserved_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get("reserved");
  if (hit !== null) return Number(hit);
  const n = countReserved_(sheet_());
  cache.put("reserved", String(n), 60);
  return n;
}


/* ---------- emailek ---------- */

function confirmationMail_(o) {
  const due = new Date(o.created.getTime() + SETTINGS.paymentDays * 864e5);
  const revolut = `https://revolut.me/${SETTINGS.revolutUser}?currency=HUF&amount=${o.total * 100}` +
    `&note=${encodeURIComponent(o.reference.slice(0, 64))}`;
  const first = firstName_(o);
  const payment = [
    ["Összeg", ft_(o.total)],
    ["Kedvezményezett", SETTINGS.beneficiary],
    ["Számlaszám", account_()],
    ["Közlemény", o.reference]
  ];
  const intro = `Köszönjük, megkaptuk a Brave Enough vinyl rendelésedet! Ezekkel az adatokkal rögzítettük:`;
  const payText = `Kérjük, ${huDate_(due)}-ig utald el a ${ft_(o.total)} összeget Revoluttal vagy banki átutalással, ` +
    `a lenti közleménnyel. Ha addig nem érkezik meg, a foglalást töröljük, és a példány újra foglalhatóvá válik.`;
  const after = `Amint megérkezik az összeg, emailben visszaigazoljuk a rendelést, ` +
    `és 1–2 munkanapon belül elküldjük a számlát.`;
  const fix = `Ha valamit elírtál, csak válaszolj erre az emailre, és javítjuk.`;

  const text = [
    `Szia ${first}!`, "", intro, "", lines_(orderLines_(o)), "",
    "FIZETÉS", payText, "", `Kártyával (Revolut): ${revolut}`, "", "Banki átutalással:", lines_(payment), "",
    after, "", fix, "", "Köszönjük, hogy támogatsz minket!", "biankahaidu"
  ].join("\n");

  const html = page_(`
    <p>Szia ${esc_(first)}!</p>
    <p>${esc_(intro)}</p>
    ${table_(orderLines_(o))}
    <h2 style="font:400 22px Georgia,serif;margin:28px 0 8px">Fizetés</h2>
    <p>${esc_(payText)}</p>
    <p><a href="${esc_(revolut)}" style="display:inline-block;background:#2b1c10;color:#faebcf;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold">Fizetés kártyával (Revolut)</a></p>
    <p style="margin-bottom:4px">vagy banki átutalással:</p>
    ${table_(payment)}
    <p>${esc_(after)}</p>
    <p>${esc_(fix)}</p>
    <p>Köszönjük, hogy támogatsz minket!<br>biankahaidu</p>`);

  return { subject: `Megkaptuk a rendelésed – Brave Enough vinyl (${o.id})`, text, html };
}

function paidMail_(o) {
  const first = firstName_(o);
  const details = [
    ["Rendelésszám", o.id],
    ["Darabszám", o.qty + " db"],
    ["Átvétel", o.delivery],
    ["Foxpost automata", o.foxpost],
    ["Szállítási cím", o.shipping],
    ["Befizetve", ft_(o.total)]
  ].filter(([, v]) => v);
  const intro = `Megérkezett a befizetésed, köszönjük! A Brave Enough vinyl rendelésed ezzel végleges.`;
  const next = `1–2 munkanapon belül emailben elküldjük a számlát, és ${handover_(o)}`;
  const ask = `Ha kérdésed van, csak válaszolj erre az emailre.`;

  const text = [
    `Szia ${first}!`, "", intro, "", lines_(details), "", next, "", ask, "", "Köszönjük, hogy támogatsz minket!", "biankahaidu"
  ].join("\n");

  const html = page_(`
    <p>Szia ${esc_(first)}!</p>
    <p>${esc_(intro)}</p>
    ${table_(details)}
    <p>${esc_(next)}</p>
    <p>${esc_(ask)}</p>
    <p>Köszönjük, hogy támogatsz minket!<br>biankahaidu</p>`);

  return { subject: `Megérkezett a befizetésed – Brave Enough vinyl (${o.id})`, text, html };
}

// hogyan jut el a lemez a vevőhöz, az átvételi mód szerint (a DELIVERY_FEES kulcsai)
function handover_(o) {
  const today = today_();
  const holiday = today <= SETTINGS.holidayShipBy ? " – a két ünnep között, így szilveszterre megérkezik"
    : today <= SETTINGS.holidayEnd ? " – az ünnepek miatt az új évben" : "";
  if (o.delivery === "Foxpost automata") return `feladjuk a lemezt a választott Foxpost automatába${holiday}.`;
  if (o.delivery === "Foxpost házhozszállítás") return `feladjuk a lemezt a megadott címre${holiday}.`;

  // személyes átvétel: a listening party-n, vagy ha az már elmúlt (vagy nincs megadva), egyeztetett időpontban
  const party = /^\d{4}-\d{2}-\d{2}$/.test(SETTINGS.listeningPartyDate) && today_() <= SETTINGS.listeningPartyDate;
  if (!party) return "a lemezt személyesen, Budapesten veheted át: válaszolj erre az emailre, és egyeztetünk egy időpontot.";
  const [, m, d] = SETTINGS.listeningPartyDate.split("-").map(Number);
  const v = SETTINGS.listeningPartyVenue, vUrl = SETTINGS.listeningPartyVenueUrl;
  const venue = v ? `, helyszín: ${v}${vUrl ? ` (${vUrl})` : ""}` : "";
  const link = SETTINGS.listeningPartyUrl ? ` Részletek az eseményben: ${SETTINGS.listeningPartyUrl}` : "";
  return `a lemezt a listening party-n (${MONTHS[m - 1]} ${d}.)${venue} veheted át ` +
    `(ha nem volna jó, egyeztessünk egy másik időpontot).${link}`;
}

function notificationMail_(o) {
  const sheetUrl = SpreadsheetApp.getActive().getUrl();
  const lines = orderLines_(o).concat([["Közlemény", o.reference], ["Forrás", o.source]]);
  const text = [lines_(lines), "", `Táblázat: ${sheetUrl}`].join("\n");
  const html = page_(`
    ${table_(lines)}
    <p><a href="${esc_(sheetUrl)}">Megnyitás a táblázatban</a></p>`);
  return { subject: `Új vinyl-rendelés – ${o.id} – ${o.name} (${o.qty} db)`, text, html };
}

function orderLines_(o) {
  return [
    ["Rendelésszám", o.id],
    ["Név", o.name],
    ["Email", o.email],
    ["Telefon", o.phone],
    ["Számlázási cím", billingAddress_(o)],
    ["Darabszám", o.qty + " db"],
    ["Átvétel", o.delivery],
    ["Foxpost automata", o.foxpost],
    ["Szállítási cím", o.shipping],
    ["Megjegyzés", o.note],
    ["Hírlevél", o.newsletter],
    ["Ár", o.priceNote],
    ["Fizetendő", ft_(o.total)]
  ].filter(([, v]) => v);
}

function send_(to, mail, extra) {
  const opts = Object.assign({ name: SETTINGS.senderName, htmlBody: mail.html }, extra);
  if (GmailApp.getAliases().indexOf(SETTINGS.fromAddress) !== -1) opts.from = SETTINGS.fromAddress;
  else if (!opts.replyTo) opts.replyTo = SETTINGS.fromAddress;
  GmailApp.sendEmail(to, mail.subject, mail.text, opts);
}

function page_(body) {
  return `<div style="background:#faebcf;padding:24px 12px"><div style="max-width:560px;margin:0 auto;background:#f6eedf;` +
    `border:1px solid #cdb895;border-radius:12px;padding:24px;color:#2b1c10;font:16px/1.55 Arial,sans-serif">` +
    `<h1 style="font:italic 400 30px Georgia,serif;margin:0 0 16px">Brave Enough</h1>${body}</div></div>`;
}

function table_(rows) {
  return `<table style="border-collapse:collapse;width:100%;margin:8px 0 16px">` + rows.map(([k, v]) =>
    `<tr><td style="padding:6px 12px 6px 0;color:#6b4a2e;vertical-align:top;white-space:nowrap">${esc_(k)}</td>` +
    `<td style="padding:6px 0;border-bottom:1px solid #cdb895">${esc_(v)}</td></tr>`).join("") + `</table>`;
}

const lines_ = rows => rows.map(([k, v]) => `${k}: ${v}`).join("\n");


/* ---------- segédfüggvények ---------- */

function sheet_() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(SETTINGS.sheetName);
  if (!sheet) throw new Error(`Nincs „${SETTINGS.sheetName}” lap – futtasd a setup függvényt.`);
  return sheet;
}

// a felhasználói szöveg ne fusson le képletként (pl. „+36…” vagy „=…”)
const cell_ = v => typeof v === "string" && /^[=+\-@]/.test(v) ? "'" + v : v === undefined ? "" : v;

const firstName_ = o => o.name.split(" ").slice(-1)[0] || o.name;  // magyar névsorrend: a keresztnév a végén
const billingAddress_ = o => `${o.billZip} ${o.billCity}, ${o.billStreet}`;
const account_ = () => SETTINGS.iban.replace(/\s/g, "").slice(4).match(/.{8}/g).join("-");  // belföldi alak (8-8-8 számjegy)
const ft_ = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " Ft";
const esc_ = v => String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const stamp_ = () => Utilities.formatDate(new Date(), SETTINGS.timeZone, "yyyy-MM-dd HH:mm");
const today_ = () => Utilities.formatDate(new Date(), SETTINGS.timeZone, "yyyy-MM-dd");
const huDate_ = d => {
  const [y, m, day] = Utilities.formatDate(d, SETTINGS.timeZone, "yyyy-M-d").split("-");
  return `${y}. ${MONTHS[m - 1]} ${day}`;  // pont nélkül, mert rag követi („31-ig”)
};
const json_ = obj => ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);


/* ---------- egyszer futtatandó / tesztelő függvények (a szerkesztőből) ---------- */

// létrehozza és beállítja a „Rendelések” lapot, és telepíti a fizetés-visszaigazoló triggert; többször is futtatható
function setup() {
  const ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone(SETTINGS.timeZone);
  const sheet = ss.getSheetByName(SETTINGS.sheetName) || ss.insertSheet(SETTINGS.sheetName);
  sheet.getRange(1, 1, 1, COLUMNS.length).setValues([COLUMNS.map(c => c[1])]).setFontWeight("bold");
  sheet.setFrozenRows(1);

  const rows = sheet.getMaxRows() - 1;
  // a telefonszám és az irányítószám maradjon szöveg (ne vesszen el a kezdő 0)
  [COL.phone, COL.billZip].forEach(c => sheet.getRange(2, c, rows).setNumberFormat("@"));
  sheet.getRange(2, COL.created, rows).setNumberFormat("yyyy-mm-dd hh:mm");
  sheet.getRange(2, COL.status, rows).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(Object.values(STATUS), true).build());

  const all = sheet.getRange(2, 1, rows, COLUMNS.length);
  const statusCell = "$" + String.fromCharCode(64 + COL.status) + "2";
  sheet.setConditionalFormatRules([
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(`=${statusCell}="${STATUS.paid}"`)
      .setBackground("#d9ead3").setRanges([all]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(`=${statusCell}="${STATUS.cancelled}"`)
      .setBackground("#eeeeee").setFontColor("#999999").setRanges([all]).build()
  ]);

  // akik a trigger bekapcsolása előtt lettek „Fizetve”, ne kapjanak utólag levelet, ha később hozzányúlunk az állapotukhoz
  const last = sheet.getLastRow();
  if (last >= 2) {
    sheet.getRange(2, 1, last - 1, COLUMNS.length).getValues().forEach((r, i) => {
      if (r[COL.status - 1] === STATUS.paid && !r[COL.paidSent - 1]) {
        sheet.getRange(i + 2, COL.paidSent).setValue("nem küldtük (korábban fizetett)");
      }
    });
  }

  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === "onStatusEdit")) {
    ScriptApp.newTrigger("onStatusEdit").forSpreadsheet(ss).onEdit().create();
  }
}

// a két vevői emailt (foglalás, befizetés) mintaként elküldi a saját Gmail-címedre (és közben elkéri a szükséges engedélyeket)
function testEmail() {
  const o = parseOrder_({
    nev: "Minta Bianka", email: Session.getEffectiveUser().getEmail(), telefon: "+36 30 123 4567",
    szamlazasi_irsz: "1051", szamlazasi_telepules: "Budapest", szamlazasi_cim: "Minta utca 1.",
    darab: "2", atvetel: "Foxpost automata", foxpost_automata: "Minta automata – 1051 Budapest (hu1234)",
    megjegyzes: "Ez csak egy teszt.", aszf: "igen"
  });
  priceOrder_(o, 0);
  Object.assign(o, { id: "BE-TESZT", reference: `Brave Enough vinyl – ${o.name}`, created: new Date() });
  send_(o.email, confirmationMail_(o));
  send_(o.email, paidMail_(o));
  Logger.log("Elküldve ide: " + o.email + (GmailApp.getAliases().indexOf(SETTINGS.fromAddress) !== -1
    ? ", feladó: " + SETTINGS.fromAddress
    : `. A(z) ${SETTINGS.fromAddress} még nincs beállítva küldő címként a Gmailben, ezért a Gmail-címről ment ki.`));
}
