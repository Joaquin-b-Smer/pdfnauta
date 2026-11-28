import type { CellDataType, ParsedCellValue } from "./types";

const CURRENCY_PREFIX_RE =
  /^(US\$|U\$S|USD|ARS|EUR|BRL|CLP|MXN|COP|PEN|UYU|GBP|\$|€|£)\s*/i;
const CURRENCY_SUFFIX_RE =
  /\s*(US\$|U\$S|USD|ARS|EUR|BRL|CLP|MXN|COP|PEN|UYU|GBP|\$|€|£)$/i;

const SPANISH_MONTHS: Record<string, number> = {
  ene: 0,
  enero: 0,
  feb: 1,
  febrero: 1,
  mar: 2,
  marzo: 2,
  abr: 3,
  abril: 3,
  may: 4,
  mayo: 4,
  jun: 5,
  junio: 5,
  jul: 6,
  julio: 6,
  ago: 7,
  agosto: 7,
  sep: 8,
  sept: 8,
  septiembre: 8,
  setiembre: 8,
  oct: 9,
  octubre: 9,
  nov: 10,
  noviembre: 10,
  dic: 11,
  diciembre: 11,
  jan: 0,
  apr: 3,
  aug: 7,
  dec: 11,
};

function parseLocaleNumber(
  rawNum: string
): { value: number; decimals: number } | null {
  let s = rawNum.trim();
  if (!s) return null;

  // Accounting negative format: (1.250,50)
  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  if (s.startsWith("-") || s.startsWith("−")) {
    negative = !negative;
    s = s.slice(1).trim();
  } else if (s.startsWith("+")) {
    s = s.slice(1).trim();
  }

  // Remove internal thin/regular spaces used as thousands separators (e.g. "1 250,00")
  s = s.replace(/[\u00A0\s]/g, "");
  if (!/^[\d.,]+$/.test(s)) return null;

  // Preserve leading-zero codes (e.g., "0042", "0001") as text, not integers
  if (/^0\d+$/.test(s)) return null;

  const dotCount = (s.match(/\./g) || []).length;
  const commaCount = (s.match(/,/g) || []).length;

  let normalized = s;
  let decimals = 0;

  if (dotCount > 0 && commaCount > 0) {
    const lastDot = s.lastIndexOf(".");
    const lastComma = s.lastIndexOf(",");
    if (lastComma > lastDot) {
      // European / LatAm format: 1.234.567,89
      const decPart = s.slice(lastComma + 1);
      if (!/^\d{1,6}$/.test(decPart)) return null;
      normalized = s.replace(/\./g, "").replace(",", ".");
      decimals = decPart.length;
    } else {
      // US format: 1,234,567.89
      const decPart = s.slice(lastDot + 1);
      if (!/^\d{1,6}$/.test(decPart)) return null;
      normalized = s.replace(/,/g, "");
      decimals = decPart.length;
    }
  } else if (commaCount > 0) {
    if (commaCount === 1) {
      const [intPart, fracPart] = s.split(",");
      // Treat as thousands separator only if exact 3 digits AND integer part is 1-3 digits without leading 0
      // Actually in Spanish/LatAm invoices "1,500" vs "12,50" -> if fracPart has 3 digits and intPart <= 3 digits and intPart != "0", ambiguous:
      // In LatAm/ES spreadsheets, comma with 1-2 digits is always decimal; 3 digits with intPart >= 1000 is invalid anyway.
      if (fracPart.length === 3 && intPart.length >= 1 && intPart.length <= 3 && intPart !== "0") {
        // US thousands format like "1,250"
        normalized = intPart + fracPart;
        decimals = 0;
      } else if (/^\d{1,6}$/.test(fracPart)) {
        normalized = `${intPart}.${fracPart}`;
        decimals = fracPart.length;
      } else {
        return null;
      }
    } else {
      // Multiple commas -> thousands separators (1,234,567)
      if (!/^\d{1,3}(,\d{3})+$/.test(s)) return null;
      normalized = s.replace(/,/g, "");
      decimals = 0;
    }
  } else if (dotCount > 0) {
    if (dotCount === 1) {
      const [intPart, fracPart] = s.split(".");
      if (fracPart.length === 3 && intPart.length >= 1 && intPart.length <= 3 && intPart !== "0") {
        // LatAm thousands format like "1.250" (common in ARS/CLP/COP/EUR invoices)
        // Only treat as integer thousands when intPart > 0 and fracPart is 3 digits
        normalized = intPart + fracPart;
        decimals = 0;
      } else if (/^\d{1,6}$/.test(fracPart)) {
        normalized = s;
        decimals = fracPart.length;
      } else {
        return null;
      }
    } else {
      // Multiple dots -> LatAm/EU thousands separators (1.234.567)
      if (!/^\d{1,3}(\.\d{3})+$/.test(s)) return null;
      normalized = s.replace(/\./g, "");
      decimals = 0;
    }
  }

  const num = Number(normalized);
  if (!Number.isFinite(num)) return null;
  return {
    value: negative ? -num : num,
    decimals,
  };
}

function tryParseDate(raw: string): Date | null {
  const s = raw.trim();
  if (!s || s.length < 6 || s.length > 24) return null;

  // ISO: YYYY-MM-DD or YYYY/MM/DD
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const d = Number(m[3]);
    if (y >= 1900 && y <= 2150 && mo >= 0 && mo <= 11 && d >= 1 && d <= 31) {
      const dt = new Date(Date.UTC(y, mo, d));
      if (dt.getUTCMonth() === mo && dt.getUTCDate() === d) return dt;
    }
    return null;
  }

  // DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY, DD/MM/YY
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) {
    const d = Number(m[1]);
    const mo = Number(m[2]) - 1;
    let y = Number(m[3]);
    if (m[3].length === 2) {
      y += y >= 70 ? 1900 : 2000;
    }
    if (y >= 1900 && y <= 2150 && mo >= 0 && mo <= 11 && d >= 1 && d <= 31) {
      const dt = new Date(Date.UTC(y, mo, d));
      if (dt.getUTCMonth() === mo && dt.getUTCDate() === d) return dt;
    }
    return null;
  }

  // DD mes YYYY (e.g. "28 nov 2026" or "15-ene-2026")
  m = s.toLowerCase().match(/^(\d{1,2})[\s/-]+([a-z]{3,10})[\s/.,-]+(\d{2}|\d{4})$/);
  if (m && m[2] in SPANISH_MONTHS) {
    const d = Number(m[1]);
    const mo = SPANISH_MONTHS[m[2]];
    let y = Number(m[3]);
    if (m[3].length === 2) y += y >= 70 ? 1900 : 2000;
    if (y >= 1900 && y <= 2150 && d >= 1 && d <= 31) {
      const dt = new Date(Date.UTC(y, mo, d));
      if (dt.getUTCMonth() === mo && dt.getUTCDate() === d) return dt;
    }
  }

  return null;
}

export function parseCellValue(rawInput: string): ParsedCellValue {
  const raw = (rawInput ?? "").trim();
  if (!raw) {
    return { raw: "", type: "empty" };
  }

  // Avoid misclassifying CUIT/DNI/invoice codes/phone numbers with hyphens like 20-12345678-9 or 0001-00001234
  if (/^\d{2,5}-\d{4,10}(-\d{1,2})?$/.test(raw)) {
    return { raw, type: "text" };
  }

  // 1. Date check first (so "05/01/2026" isn't confused with numbers)
  const dt = tryParseDate(raw);
  if (dt) {
    return { raw, type: "date", dateValue: dt };
  }

  // 2. Percentage check
  if (raw.endsWith("%")) {
    const numPart = raw.slice(0, -1).trim();
    const parsed = parseLocaleNumber(numPart);
    if (parsed !== null) {
      return {
        raw,
        type: "percent",
        numericValue: parsed.value / 100,
        decimals: parsed.decimals,
      };
    }
  }

  // 3. Currency check (prefix or suffix, including negative signs before/after symbol)
  let work = raw;
  let negativeOuter = false;
  if (work.startsWith("(") && work.endsWith(")")) {
    negativeOuter = true;
    work = work.slice(1, -1).trim();
  }
  if (work.startsWith("-") || work.startsWith("−")) {
    negativeOuter = !negativeOuter;
    work = work.slice(1).trim();
  }

  const prefixMatch = work.match(CURRENCY_PREFIX_RE);
  const suffixMatch = !prefixMatch ? work.match(CURRENCY_SUFFIX_RE) : null;
  if (prefixMatch || suffixMatch) {
    const symbol = (prefixMatch?.[1] || suffixMatch?.[1] || "$").toUpperCase();
    const stripped = prefixMatch
      ? work.slice(prefixMatch[0].length).trim()
      : work.slice(0, work.length - (suffixMatch?.[0].length || 0)).trim();
    const parsed = parseLocaleNumber(stripped);
    if (parsed !== null) {
      return {
        raw,
        type: "currency",
        numericValue: negativeOuter ? -parsed.value : parsed.value,
        currencySymbol: symbol === "EUR" ? "€" : symbol === "USD" || symbol === "U$S" ? "US$" : symbol,
        decimals: Math.max(parsed.decimals, 2),
      };
    }
  }

  // 4. Plain numeric check
  const plainNum = parseLocaleNumber(raw);
  if (plainNum !== null) {
    return {
      raw,
      type: "number",
      numericValue: plainNum.value,
      decimals: plainNum.decimals,
    };
  }

  return { raw, type: "text" };
}

export function inferColumnTypes(
  rows: string[][],
  hasHeader: boolean
): CellDataType[] {
  if (rows.length === 0) return [];
  const colCount = rows[0].length;
  const dataRows = hasHeader && rows.length > 1 ? rows.slice(1) : rows;
  const result: CellDataType[] = [];

  for (let c = 0; c < colCount; c++) {
    const counts: Record<CellDataType, number> = {
      text: 0,
      number: 0,
      currency: 0,
      percent: 0,
      date: 0,
      empty: 0,
    };
    let nonEmpty = 0;

    for (const row of dataRows) {
      const parsed = parseCellValue(row[c] ?? "");
      counts[parsed.type]++;
      if (parsed.type !== "empty") nonEmpty++;
    }

    if (nonEmpty === 0) {
      result.push("text");
      continue;
    }

    // Dominant typed column threshold >= 60% of non-empty cells
    const typedOrder: CellDataType[] = ["currency", "percent", "date", "number"];
    let chosen: CellDataType = "text";
    for (const candidate of typedOrder) {
      if (counts[candidate] / nonEmpty >= 0.6) {
        chosen = candidate;
        break;
      }
    }
    // Mixed currency + plain numbers in the same financial column -> currency
    if (
      chosen === "text" &&
      counts.currency > 0 &&
      (counts.currency + counts.number) / nonEmpty >= 0.75
    ) {
      chosen = "currency";
    }
    result.push(chosen);
  }

  return result;
}
