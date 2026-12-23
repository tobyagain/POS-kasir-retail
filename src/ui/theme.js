// Theme manager & store monogram helper (offline-first, IndexedDB + localStorage pre-paint)
import { getByKey, put } from '../data/db.js';

export const DEFAULT_THEME_ID = 'slate-teal';
const THEME_STORAGE_KEY = 'pos_ui_theme';

export const THEMES = [
  {
    id: 'slate-teal',
    name: 'Slate Teal',
    mode: 'Light',
    tag: 'Clean Retail Daylight',
    themeColor: '#0d9488',
    swatches: ['#eef2f6', '#ffffff', '#0d9488', '#059669'],
  },
  {
    id: 'midnight-emerald',
    name: 'Midnight Emerald',
    mode: 'Dark',
    tag: 'Nyaman Kasir Malam',
    themeColor: '#0f172a',
    swatches: ['#0b1120', '#0f172a', '#10b981', '#6ee7b7'],
  },
  {
    id: 'royal-indigo',
    name: 'Royal Indigo',
    mode: 'Light',
    tag: 'Tajam & Profesional',
    themeColor: '#4f46e5',
    swatches: ['#f1f5f9', '#ffffff', '#4f46e5', '#059669'],
  },
  {
    id: 'warm-paper',
    name: 'Warm Paper',
    mode: 'Light',
    tag: 'Ramah Mata & Hangat',
    themeColor: '#c2410c',
    swatches: ['#f5f0e8', '#fffdf9', '#c2410c', '#15803d'],
  },
  {
    id: 'carbon-amber',
    name: 'Carbon Amber',
    mode: 'Dark',
    tag: 'Kontras Tinggi & Bold',
    themeColor: '#161619',
    swatches: ['#121214', '#161619', '#f59e0b', '#10b981'],
  },
  {
    id: 'nordic-ocean',
    name: 'Nordic Ocean',
    mode: 'Light + Dark Rail',
    tag: 'Supermarket & Fokus Tinggi',
    themeColor: '#0f172a',
    swatches: ['#eef4fa', '#0f172a', '#0284c7', '#059669'],
  },
];

export function getThemeMeta(id) {
  return THEMES.find((t) => t.id === id) || THEMES[0];
}

export function getStoreInitials(nama) {
  const clean = String(nama || '').trim();
  if (!clean) return 'PR';
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export function applyTheme(themeId) {
  const meta = getThemeMeta(themeId);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = meta.id;
    const metaTag = document.querySelector('meta[name="theme-color"]');
    if (metaTag) metaTag.setAttribute('content', meta.themeColor);

    const railBtn = document.getElementById('btn-cycle-theme');
    if (railBtn) {
      railBtn.title = `Tema: ${meta.name} (${meta.mode}) — klik untuk ganti`;
    }
    const railLabel = document.getElementById('rail-theme-label');
    if (railLabel) {
      railLabel.textContent = meta.name.split(' ')[0];
    }
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, meta.id);
    }
  } catch {
    // Abaikan jika storage dibatasi
  }
  return meta;
}

export async function loadSavedTheme() {
  let savedId = null;
  try {
    const rec = await getByKey('meta', 'uiTheme');
    savedId = rec?.value || null;
  } catch {
    savedId = null;
  }
  if (!savedId) {
    try {
      if (typeof localStorage !== 'undefined') {
        savedId = localStorage.getItem(THEME_STORAGE_KEY);
      }
    } catch {
      savedId = null;
    }
  }
  return applyTheme(savedId || DEFAULT_THEME_ID);
}

export async function saveTheme(themeId) {
  const meta = applyTheme(themeId);
  await put('meta', { key: 'uiTheme', value: meta.id });
  return meta;
}

export async function cycleTheme() {
  const currentId = typeof document !== 'undefined' ? document.documentElement.dataset.theme : DEFAULT_THEME_ID;
  const idx = THEMES.findIndex((t) => t.id === currentId);
  const next = THEMES[(idx + 1) % THEMES.length];
  return saveTheme(next.id);
}
