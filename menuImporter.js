const os = require('os');
const readXlsxFile = require('read-excel-file/node');
const { PDFParse } = require('pdf-parse');
const { createWorker } = require('tesseract.js');

const NON_VEG_RE = /\b(chicken|mutton|lamb|goat|fish|prawn|prawns|shrimp|crab|lobster|squid|egg|eggs|omelette|omlette|keema|kheema|murgh|murg|gosht|tandoori\s+chicken|butter\s+chicken|biryani\s*\(?(?:chicken|mutton|egg|fish)|non[\s-]?veg|meat|bacon|ham|pepperoni|salami|sausage|turkey|duck|pomfret|surmai|rohu|hilsa|tikka\s+(?:chicken|fish|mutton)|seekh\s+(?:chicken|mutton)|tangdi|reshmi|afghani\s+chicken|kadai\s+chicken)\b|\((?:nv|non[\s-]?veg)\)|\[(?:nv|non[\s-]?veg)\]/i;
const VEG_EXPLICIT_RE = /\b(paneer|veg|vegetable|mushroom|gobi|gobhi|aloo|palak|dal|daal|chana|rajma|bhindi|baingan|malai\s+kofta|soy|soya|tofu|cheese|corn|margherita|papad|raita|lassi|chai|tea|coffee|juice|shake|falooda|kulfi|gulab\s+jamun|rasmalai|ice\s+cream|naan|roti|paratha|kulcha|chapati|puri|bhatura|rice|jeera\s+rice|pulao|khichdi|dosa|idli|vada|uttapam|upma|poha)\b|\((?:v|veg)\)|\[(?:v|veg)\]/i;

const KNOWN_CAT_PATTERNS = [
  { re: /^(?:starters?|appetizers?|kebabs?|tandoori\s+starters?|veg\s+starters?|non[\s-]?veg\s+starters?|chaat|snacks?|quick\s+bites?|finger\s+food)$/i, cat: 'Starters' },
  { re: /^(?:soups?(?:\s*&\s*salads?)?|salads?)$/i, cat: 'Soups & Salads' },
  { re: /^(?:main\s*course|curries|gravy|indian\s+main|veg\s+main\s+course|non[\s-]?veg\s+main\s+course|paneer\s+specials?|dal(?:\s*&\s*rice)?|sabzi|indian\s+curries)$/i, cat: 'Main Course' },
  { re: /^(?:biryani(?:\s*&\s*rice)?|rice(?:\s*&\s*biryani)?|pulao|fried\s+rice(?:\s*&\s*noodles)?)$/i, cat: 'Biryani & Rice' },
  { re: /^(?:breads?|roti(?:\s*\/?\s*naan)?|indian\s+breads?|naan\s*&\s*roti|paratha|tandoor\s+breads?)$/i, cat: 'Breads' },
  { re: /^(?:chinese|indo[\s-]?chinese|noodles(?:\s*&\s*rice)?|momos?|oriental)$/i, cat: 'Chinese' },
  { re: /^(?:south\s+indian|dosa|idli(?:\s*&\s*vada)?|tiffin)$/i, cat: 'South Indian' },
  { re: /^(?:pizza|pasta|burgers?|sandwiches?|fast\s+food|continental|cafe)$/i, cat: 'Fast Food' },
  { re: /^(?:beverages?|drinks?|cold\s+drinks?|mocktails?|shakes?(?:\s*&\s*juices?)?|juices?|tea(?:\s*&\s*coffee)?|coffee|lassi(?:\s*&\s*shakes?)?|hot\s+beverages?|cold\s+beverages?)$/i, cat: 'Beverages' },
  { re: /^(?:desserts?|sweets?|ice\s*cream|mithai|bakery|cakes?)$/i, cat: 'Desserts' },
  { re: /^(?:combos?|thali|thalis|value\s+meals?|meal\s+box(?:es)?|platters?)$/i, cat: 'Combos' }
];

const IGNORE_LINE_RE = /^(?:gst(?:in)?|fssai|tel|phone|mob(?:ile)?|call|address|road|street|nagar|pin|website|www\.|http|email|@|invoice|bill|menu\s*card|price\s*list|rate\s*card|thank\s*you|visit\s*again|note:|terms|tax(?:es)?\s+extra|all\s+prices|page\s+\d+|sr\.?\s*no|s\.?\s*no|item\s+name|particulars|description)\b/i;

function inferVeg(name, explicitHint) {
  if (explicitHint !== undefined && explicitHint !== null && String(explicitHint).trim() !== '') {
    const s = String(explicitHint).trim().toLowerCase();
    if (s === 'false' || s === '0' || s === 'no' || s === 'non-veg' || s === 'non veg' || s === 'nonveg' || s === 'nv') return false;
    if (s === 'true' || s === '1' || s === 'yes' || s === 'veg' || s === 'v') return true;
  }
  const text = String(name || '');
  if (NON_VEG_RE.test(text)) return false;
  if (VEG_EXPLICIT_RE.test(text)) return true;
  return true;
}

function cleanCategoryLabel(rawCat) {
  const s = String(rawCat || '')
    .replace(/[•|:*#\-–—_=~[\]{}()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return 'Main Course';
  for (const entry of KNOWN_CAT_PATTERNS) {
    if (entry.re.test(s)) return entry.cat;
  }
  return s.slice(0, 40);
}

function inferCategory(name, currentCat) {
  if (currentCat) return currentCat;
  const n = String(name || '').toLowerCase();
  if (/\b(naan|nan|roti|kulcha|paratha|chapati|bhakri|bhatura|puri)\b/.test(n)) return 'Breads';
  if (/\b(tea|chai|coffee|espresso|latte|cappuccino|lassi|buttermilk|chaas|juice|shake|mojito|mocktail|soda|cola|water|limbu|lemonade)\b/.test(n)) return 'Beverages';
  if (/\b(gulab\s*jamun|rasmalai|jalebi|halwa|kheer|ice\s*cream|brownie|cake|pastry|kulfi|rabri|dessert)\b/.test(n)) return 'Desserts';
  if (/\b(biryani|pulao|fried\s+rice|jeera\s+rice|steamed\s+rice|khichdi)\b/.test(n)) return 'Biryani & Rice';
  if (/\b(dosa|idli|vada|uttapam|appe|sambhar)\b/.test(n)) return 'South Indian';
  if (/\b(manchurian|noodles|hakka|chowmein|momo|momos|spring\s+roll|chilli\s+paneer|chilli\s+chicken|schezwan)\b/.test(n)) return 'Chinese';
  if (/\b(tikka|kabab|kebab|pakoda|pakora|samosa|bhaji|bhajji|fries|nuggets|popcorn|crispy|starter|soup)\b/.test(n)) return 'Starters';
  if (/\b(thali|combo|platter|meal)\b/.test(n)) return 'Combos';
  if (/\b(pizza|burger|pasta|sandwich|wrap|roll|toast)\b/.test(n)) return 'Fast Food';
  return 'Main Course';
}

function sanitizeDishName(raw) {
  let s = String(raw || '')
    .replace(/^[\d]{1,3}[.)\s-]+(?=[A-Za-z])/, '')
    .replace(/\.{2,}/g, ' ')
    .replace(/[-–—_]{2,}/g, ' ')
    .replace(/\((?:v|veg|nv|non[\s-]?veg)\)/gi, '')
    .replace(/\[(?:v|veg|nv|non[\s-]?veg)\]/gi, '')
    .replace(/\b(?:rs\.?|inr|₹)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  s = s.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9)]+$/g, '').trim();
  return s.slice(0, 100);
}

function parsePriceNumber(val) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return (val >= 1 && val <= 99999) ? Math.round(val) : 0;
  }
  const s = String(val || '').replace(/,/g, '').trim();
  const m = s.match(/(\d{1,5})(?:\.\d{1,2})?/);
  if (!m) return 0;
  const n = Math.round(Number(m[1]));
  if (!Number.isFinite(n) || n < 1 || n > 99999) return 0;
  return n;
}

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  const src = String(text || '').slice(0, 2 * 1024 * 1024);
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; }
        else inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      // wait for \n
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (rows.length >= 1500) break;
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

async function parseMenuRowsFromWorkbook(buffer, opts = {}) {
  const items = [];
  const seen = new Set();
  const isZipXlsx = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  const isLegacyXls = buffer.length >= 4 && buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0;
  if (isLegacyXls) {
    throw new Error('Legacy binary .xls format is disabled for security. Please save your menu as .xlsx or .csv and upload again.');
  }

  const sheetBuckets = [];
  const lowerName = String(opts.filename || '').toLowerCase();
  const mime = String(opts.mimeType || '').toLowerCase();
  if (!isZipXlsx || lowerName.endsWith('.csv') || mime.includes('csv')) {
    const rows = parseCsvRows(buffer.toString('utf8'));
    sheetBuckets.push({ sheetName: 'CSV', rows });
  } else {
    let sheetMeta = [];
    try {
      sheetMeta = await readXlsxFile(buffer, { getSheets: true });
    } catch (err) {
      throw new Error('Unable to read .xlsx spreadsheet safely. Please re-save as .xlsx or .csv.');
    }
    for (const s of (Array.isArray(sheetMeta) ? sheetMeta : []).slice(0, 5)) {
      const sheetName = String(s?.name || s || '').trim();
      if (!sheetName) continue;
      const rows = await readXlsxFile(buffer, { sheet: sheetName }).catch(() => []);
      if (Array.isArray(rows) && rows.length > 0) {
        sheetBuckets.push({ sheetName, rows: rows.slice(0, 1500) });
      }
    }
  }

  for (const { sheetName, rows } of sheetBuckets) {
    if (!Array.isArray(rows) || rows.length === 0) continue;

    // Locate header row within first 6 rows
    let headerIdx = -1;
    let colMap = { name: -1, price: -1, cat: -1, veg: -1, desc: -1 };
    for (let r = 0; r < Math.min(6, rows.length); r++) {
      const cells = (rows[r] || []).map(c => String(c || '').trim().toLowerCase());
      let nCol = -1, pCol = -1, cCol = -1, vCol = -1, dCol = -1;
      cells.forEach((h, idx) => {
        if (!h) return;
        if (nCol < 0 && /(?:dish|item|menu|product|food|particular|title|name)/.test(h) && !/cat|group|type|rest|hotel/.test(h)) nCol = idx;
        if (pCol < 0 && /(?:price|rate|mrp|amount|cost|rs|inr|fee|full)/.test(h)) pCol = idx;
        if (cCol < 0 && /(?:cat|category|section|group|course|menu\s*type)/.test(h)) cCol = idx;
        if (vCol < 0 && /(?:veg|non[\s-]?veg|diet|food\s*type|^type$)/.test(h)) vCol = idx;
        if (dCol < 0 && /(?:desc|description|detail|note|info|ingred)/.test(h)) dCol = idx;
      });
      if (nCol >= 0 && pCol >= 0) {
        headerIdx = r;
        colMap = { name: nCol, price: pCol, cat: cCol, veg: vCol, desc: dCol };
        break;
      }
    }

    let currentSheetCat = sheetName && !/^(?:sheet\s*\d*|menu(?:\s*list)?|items?|data)$/i.test(sheetName.trim()) ? cleanCategoryLabel(sheetName) : '';
    const startRow = headerIdx >= 0 ? headerIdx + 1 : 0;

    for (let r = startRow; r < rows.length && items.length < 600; r++) {
      const row = rows[r] || [];
      if (!Array.isArray(row)) continue;
      const nonEmpty = row.map(c => String(c ?? '').trim()).filter(Boolean);
      if (nonEmpty.length === 0) continue;

      if (headerIdx >= 0) {
        const rawName = String(row[colMap.name] ?? '').trim();
        const rawPrice = row[colMap.price];
        const price = parsePriceNumber(rawPrice);
        if (!rawName && nonEmpty.length === 1) {
          currentSheetCat = cleanCategoryLabel(nonEmpty[0]);
          continue;
        }
        // Single text cell with no price could be section header
        if (rawName && !price && nonEmpty.length === 1 && !IGNORE_LINE_RE.test(rawName)) {
          currentSheetCat = cleanCategoryLabel(rawName);
          continue;
        }
        const cleanName = sanitizeDishName(rawName);
        if (!cleanName || cleanName.length < 2 || !price || IGNORE_LINE_RE.test(cleanName)) continue;
        const cat = colMap.cat >= 0 && String(row[colMap.cat] || '').trim()
          ? cleanCategoryLabel(row[colMap.cat])
          : inferCategory(cleanName, currentSheetCat);
        const vegHint = colMap.veg >= 0 ? row[colMap.veg] : undefined;
        const veg = inferVeg(rawName, vegHint);
        const desc = colMap.desc >= 0 ? String(row[colMap.desc] || '').trim().slice(0, 200) : '';
        const key = `${cleanName.toLowerCase()}__${cat.toLowerCase()}`;
        if (!seen.has(key)) {
          seen.add(key);
          items.push({ name: cleanName, price, cat, veg, desc });
        }
      } else {
        // Headerless fallback: look for dish text + numeric price in any cells
        if (nonEmpty.length === 1 && !/\d/.test(nonEmpty[0])) {
          currentSheetCat = cleanCategoryLabel(nonEmpty[0]);
          continue;
        }
        let foundName = '';
        let foundPrice = 0;
        let foundCat = '';
        let foundVeg;
        for (const cell of nonEmpty) {
          if (/^(?:veg|non[\s-]?veg|nv|v)$/i.test(cell)) {
            foundVeg = cell;
            continue;
          }
          if (/^\d{1,5}(?:\.\d{1,2})?$/.test(cell.replace(/[,₹rs.\s/-]/gi, '')) && !foundPrice) {
            const p = parsePriceNumber(cell);
            if (p > 0) { foundPrice = p; continue; }
          }
          if (!foundName && cell.length >= 2 && /[A-Za-z]/.test(cell) && !IGNORE_LINE_RE.test(cell)) {
            foundName = cell;
          } else if (foundName && !foundCat && /[A-Za-z]/.test(cell)) {
            foundCat = cell;
          }
        }
        const cleanName = sanitizeDishName(foundName);
        if (cleanName && cleanName.length >= 2 && foundPrice > 0) {
          const cat = foundCat ? cleanCategoryLabel(foundCat) : inferCategory(cleanName, currentSheetCat);
          const veg = inferVeg(foundName, foundVeg);
          const key = `${cleanName.toLowerCase()}__${cat.toLowerCase()}`;
          if (!seen.has(key)) {
            seen.add(key);
            items.push({ name: cleanName, price: foundPrice, cat, veg, desc: '' });
          }
        }
      }
    }
  }
  return items;
}

function parseMenuLinesText(rawText) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map(l => l.replace(/\t+/g, '  ').trim())
    .filter(Boolean);

  const items = [];
  const seen = new Set();
  let activeCat = '';

  for (let i = 0; i < lines.length && items.length < 600; i++) {
    let line = lines[i];
    if (!line || line.length < 2) continue;
    if (IGNORE_LINE_RE.test(line)) continue;
    // Skip phone numbers or pure symbols
    if (/(?:\+91[\s-]?)?[6-9]\d{9}\b/.test(line) && !/[A-Za-z]{4,}/.test(line.replace(/(?:call|phone|mob|tel|order)/gi, ''))) continue;

    // Check if pure section header (e.g., "STARTERS", "--- Beverages ---", "Main Course:")
    const headerCandidate = line.replace(/[•*#\-–—_=:[\]()]/g, ' ').replace(/\s+/g, ' ').trim();
    const hasPriceAtAll = /(?:₹|rs\.?|inr)\s*\d|\b\d{2,4}\s*\/-|\s\d{2,4}(?:\.\d{1,2})?$/.test(line);
    if (!hasPriceAtAll && headerCandidate.length >= 3 && headerCandidate.length <= 36 && !/\d/.test(headerCandidate)) {
      const matchedCat = KNOWN_CAT_PATTERNS.find(k => k.re.test(headerCandidate));
      if (matchedCat) {
        activeCat = matchedCat.cat;
        continue;
      }
      if (/^[A-Z\s&/]+$/.test(headerCandidate) || /:$/.test(line)) {
        activeCat = cleanCategoryLabel(headerCandidate);
        continue;
      }
    }

    let worked = line;
    // First detect multi-column OCR lines like "Pithale 140/- Roti 20" or "Methi-Pithale 150/- Butter Roti 25"
    const colMatches = [...worked.matchAll(/([A-Za-z][A-Za-z0-9\s&'().,-]{1,42}?)\s*(?:\.{2,}|[-–—]{2,}|\s{1,})?\s*(?:₹|rs\.?|inr)?\s*(\d{2,4})(?:\.\d{1,2})?(?:\s*\/-)?(?=\s+|$)/gi)];
    if (colMatches.length >= 2) {
      let pushedCol = false;
      for (const m of colMatches) {
        const rawDish = m[1];
        const price = parsePriceNumber(m[2]);
        const cleanName = sanitizeDishName(rawDish);
        if (cleanName && cleanName.length >= 2 && /[A-Za-z]{2,}/.test(cleanName) && price >= 5 && price <= 25000 && !IGNORE_LINE_RE.test(cleanName)) {
          const selfCat = inferCategory(cleanName, '');
          const cat = selfCat !== 'Main Course' ? selfCat : (activeCat || selfCat);
          const veg = inferVeg(rawDish);
          const key = `${cleanName.toLowerCase()}__${cat.toLowerCase()}`;
          if (!seen.has(key)) {
            seen.add(key);
            items.push({ name: cleanName, price, cat, veg, desc: '' });
            pushedCol = true;
          }
        }
      }
      if (pushedCol) continue;
    }

    // Match trailing price patterns: ₹240, Rs 240, 240/-, 240.00, or trailing " 240"
    const priceMatch = worked.match(/(?:^|\s)(?:₹|rs\.?|inr)?\s*(\d{2,4})(?:\.\d{1,2})?(?:\s*\/-)?(?:\s*(?:\/|\||-|or)\s*(?:₹|rs\.?|inr)?\s*(\d{2,4})(?:\.\d{1,2})?(?:\s*\/-)?)?\s*$/i);
    if (priceMatch) {
      const price = parsePriceNumber(priceMatch[1]);
      let rawDish = worked.slice(0, priceMatch.index).trim();
      // Sometimes OCR puts category or weight like "(Full)"
      const cleanName = sanitizeDishName(rawDish);
      if (cleanName && cleanName.length >= 2 && /[A-Za-z]{2,}/.test(cleanName) && price >= 5 && price <= 25000 && !IGNORE_LINE_RE.test(cleanName)) {
        const cat = inferCategory(cleanName, activeCat);
        const veg = inferVeg(rawDish);
        const key = `${cleanName.toLowerCase()}__${cat.toLowerCase()}`;
        if (!seen.has(key)) {
          seen.add(key);
          items.push({ name: cleanName, price, cat, veg, desc: '' });
        }
        continue;
      }
    }

    // Also try multi-column OCR / PDF line containing 2 items separated by wide spaces OR price mid-line: e.g. "Paneer Tikka 240   Butter Naan 55"
    const multiMatches = [...worked.matchAll(/([A-Za-z][A-Za-z0-9\s&'()/-]{2,45}?)\s+(?:₹|rs\.?|inr)?\s*(\d{2,4})(?:\.\d{1,2})?(?:\s*\/-)?(?=\s{2,}|$)/gi)];
    if (multiMatches.length >= 1) {
      let pushedAny = false;
      for (const m of multiMatches) {
        const rawDish = m[1];
        const price = parsePriceNumber(m[2]);
        const cleanName = sanitizeDishName(rawDish);
        if (cleanName && cleanName.length >= 2 && /[A-Za-z]{2,}/.test(cleanName) && price >= 5 && price <= 25000 && !IGNORE_LINE_RE.test(cleanName)) {
          const cat = inferCategory(cleanName, activeCat);
          const veg = inferVeg(rawDish);
          const key = `${cleanName.toLowerCase()}__${cat.toLowerCase()}`;
          if (!seen.has(key)) {
            seen.add(key);
            items.push({ name: cleanName, price, cat, veg, desc: '' });
            pushedAny = true;
          }
        }
      }
      if (pushedAny) continue;
    }

    // Next-line price pattern: Line i = "Paneer Butter Masala", Line i+1 = "₹260" or "260/-"
    if (!hasPriceAtAll && i + 1 < lines.length) {
      const nextPriceOnly = lines[i + 1].match(/^(?:₹|rs\.?|inr)?\s*(\d{2,4})(?:\.\d{1,2})?(?:\s*\/-)?$/i);
      if (nextPriceOnly) {
        const price = parsePriceNumber(nextPriceOnly[1]);
        const cleanName = sanitizeDishName(line);
        if (cleanName && cleanName.length >= 2 && /[A-Za-z]{2,}/.test(cleanName) && price >= 5 && price <= 25000 && !IGNORE_LINE_RE.test(cleanName)) {
          const cat = inferCategory(cleanName, activeCat);
          const veg = inferVeg(line);
          const key = `${cleanName.toLowerCase()}__${cat.toLowerCase()}`;
          if (!seen.has(key)) {
            seen.add(key);
            items.push({ name: cleanName, price, cat, veg, desc: '' });
          }
          i++; // skip consumed price line
        }
      }
    }
  }

  return { items, rawLineCount: lines.length };
}

async function parseMenuFromPdf(buffer) {
  const parser = new PDFParse({ data: buffer });
  try {
    const data = await parser.getText();
    const rawText = (data && typeof data.text === 'string')
      ? data.text
      : (Array.isArray(data?.pages) ? data.pages.map(p => p.text || '').join('\n') : '');
    const parsed = parseMenuLinesText(rawText);
    return { items: parsed.items, rawLineCount: parsed.rawLineCount, sourceType: 'pdf' };
  } finally {
    try { await parser.destroy(); } catch (_) {}
  }
}

async function parseMenuFromImage(buffer) {
  const worker = await createWorker('eng', 1, { cachePath: os.tmpdir() });
  try {
    const result = await worker.recognize(buffer);
    const rawText = String(result?.data?.text || '');
    const parsed = parseMenuLinesText(rawText);
    return { items: parsed.items, rawLineCount: parsed.rawLineCount, sourceType: 'image' };
  } finally {
    try { await worker.terminate(); } catch (_) {}
  }
}

async function parseImportedMenuBuffer({ filename = '', mimeType = '', buffer }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Empty file uploaded.');
  }
  const lower = String(filename || '').toLowerCase();
  const mime = String(mimeType || '').toLowerCase();

  if (/\.(xlsx|xls|csv)$/i.test(lower) || mime.includes('spreadsheet') || mime.includes('excel') || mime.includes('csv')) {
    const items = await parseMenuRowsFromWorkbook(buffer, { filename: lower, mimeType: mime });
    return { items, rawLineCount: items.length, sourceType: 'excel' };
  }
  if (/\.pdf$/i.test(lower) || mime === 'application/pdf') {
    return parseMenuFromPdf(buffer);
  }
  if (/\.(png|jpe?g|webp|bmp|gif)$/i.test(lower) || mime.startsWith('image/')) {
    return parseMenuFromImage(buffer);
  }
  throw new Error('Unsupported file format. Please upload Menu Image (JPG/PNG), PDF, or Excel/CSV.');
}

module.exports = {
  parseMenuRowsFromWorkbook,
  parseMenuLinesText,
  parseMenuFromPdf,
  parseMenuFromImage,
  parseImportedMenuBuffer
};
