'use strict';

/* =====================================================================
   КОНСТАНТЫ МОДЕЛИ
   Индекс(t) = Солунарный_балл(t) × M_погода(t) × K_сезон × K_вид
   M_погода(t) = M_давление × M_ветер × M_температура × M_осадки × M_облачность
   ===================================================================== */
const MODEL = {
  baseline: 10,
  majorAmplitude: 65,     // большой период (верхняя/нижняя кульминация луны)
  minorAmplitude: 40,     // малый период (восход/заход луны)
  majorHalfWidthMin: 60,  // большой период ~2ч => ±60 мин
  minorHalfWidthMin: 30,  // малый период ~1ч => ±30 мин
  overlapBonus: 1.3,      // наложение на восход/закат солнца
  overlapToleranceMin: 45,
  phaseMin: 0.85,
  phaseMax: 1.20,

  pressureWindowHours: 3,

  seasonByMonth: { // 0=янв
    0: 0.70, 1: 0.70, 2: 1.15, 3: 1.15, 4: 1.15,
    5: 0.85, 6: 0.85, 7: 0.85, 8: 1.15, 9: 1.15,
    10: 0.70, 11: 0.70
  },

  categories: [
    { max: 25, label: 'Слабый' },
    { max: 50, label: 'Средний' },
    { max: 75, label: 'Хороший' },
    { max: 101, label: 'Отличный' }
  ]
};

function categoryFor(score){
  for (const c of MODEL.categories) if (score < c.max) return c.label;
  return 'Отличный';
}

function scoreColor(score){
  if (score < 25) return getCss('--low');
  if (score < 50) return getCss('--mid');
  if (score < 75) return getCss('--good-2');
  return getCss('--good');
}
function getCss(v){ return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }

/* =====================================================================
   УТИЛИТЫ
   ===================================================================== */
const $ = (sel) => document.querySelector(sel);
function debounce(fn, ms){
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
function clamp(v, lo, hi){ return Math.max(lo, Math.min(hi, v)); }
function pad2(n){ return n.toString().padStart(2,'0'); }

const WEEKDAYS = ['ВС','ПН','ВТ','СР','ЧТ','ПТ','СБ'];

/* =====================================================================
   ГЕОКОДИНГ (OpenStreetMap Nominatim)
   Прим.: для продакшена стоит проксировать через свой backend —
   политика использования Nominatim ограничивает 1 запрос/сек
   и требует идентификации клиента.
   ===================================================================== */
async function searchPlaces(query){
  if (!query || query.trim().length < 2) return [];
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=6&accept-language=ru&countrycodes=ru&q=${encodeURIComponent(query)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('geocode_failed');
  const data = await res.json();
  return data.map(item => ({
    lat: parseFloat(item.lat),
    lon: parseFloat(item.lon),
    label: formatPlaceLabel(item)
  }));
}

async function reverseGeocode(lat, lon){
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&accept-language=ru&lat=${lat}&lon=${lon}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('reverse_failed');
  const item = await res.json();
  return formatPlaceLabel(item);
}

function formatPlaceLabel(item){
  const a = item.address || {};
  const settlement = a.city || a.town || a.village || a.hamlet || a.municipality || a.county || item.name;
  const region = a.state || a.region;
  const parts = [settlement, region, 'Россия'].filter(Boolean);
  return parts.length ? parts.join(', ') : item.display_name;
}

/* =====================================================================
   ПОГОДА (Open-Meteo, без ключа, бесплатно)
   ===================================================================== */
async function fetchWeather(lat, lon){
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&hourly=temperature_2m,precipitation,cloudcover,windspeed_10m,winddirection_10m,surface_pressure` +
    `&forecast_days=6&timezone=auto`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('weather_failed');
  const data = await res.json();
  const HPA_TO_MMHG = 0.750062;
  return {
    times: data.hourly.time,               // локальные ISO-строки "YYYY-MM-DDTHH:00"
    pressure: data.hourly.surface_pressure.map(v => v * HPA_TO_MMHG), // мм рт.ст.
    temp: data.hourly.temperature_2m,
    cloud: data.hourly.cloudcover,
    wind: data.hourly.windspeed_10m,
    windDir: data.hourly.winddirection_10m,
    precip: data.hourly.precipitation,
    utcOffsetSeconds: data.utc_offset_seconds,
    timezone: data.timezone
  };
}

/* =====================================================================
   АСТРОНОМИЯ (SunCalc) — солунарный слой
   ===================================================================== */
function localTimeStringToUTCDate(isoLocal, utcOffsetSeconds){
  // isoLocal вида "2026-08-26T14:00" уже в местном времени точки
  const [datePart, timePart] = isoLocal.split('T');
  const [y,m,d] = datePart.split('-').map(Number);
  const [hh,mm] = timePart.split(':').map(Number);
  const asUTCms = Date.UTC(y, m-1, d, hh, mm, 0) - utcOffsetSeconds*1000;
  return new Date(asUTCms);
}

// находим верхнюю/нижнюю кульминацию луны сканированием высоты за сутки
function findMoonCulminations(dayStartUTC, lat, lon){
  let maxAlt = -Infinity, maxT = null;
  let minAlt = Infinity, minT = null;
  const stepMin = 5;
  for (let m = 0; m <= 24*60; m += stepMin){
    const t = new Date(dayStartUTC.getTime() + m*60000);
    const pos = SunCalc.getMoonPosition(t, lat, lon);
    if (pos.altitude > maxAlt){ maxAlt = pos.altitude; maxT = t; }
    if (pos.altitude < minAlt){ minAlt = pos.altitude; minT = t; }
  }
  return { upper: maxT, lower: minT };
}

function minutesLocal(dateUTC, utcOffsetSeconds){
  const localMs = dateUTC.getTime() + utcOffsetSeconds*1000;
  const d = new Date(localMs);
  return d.getUTCHours()*60 + d.getUTCMinutes();
}

/* =====================================================================
   МОДЕЛЬ: солунарный балл по часам одного дня
   ===================================================================== */
function buildSolunarForDay(dayStartUTC, lat, lon, utcOffsetSeconds){
  const sunTimes = SunCalc.getTimes(new Date(dayStartUTC.getTime()+12*3600*1000), lat, lon);
  const moonTimes = SunCalc.getMoonTimes(dayStartUTC, lat, lon, false);
  const culms = findMoonCulminations(dayStartUTC, lat, lon);
  const illum = SunCalc.getMoonIllumination(new Date(dayStartUTC.getTime()+12*3600*1000));

  const distFromQuarter = Math.abs(illum.fraction - 0.5) * 2; // 0..1
  const kPhase = MODEL.phaseMin + (MODEL.phaseMax - MODEL.phaseMin) * distFromQuarter;

  const events = [];
  if (culms.upper) events.push({ t: minutesLocal(culms.upper, utcOffsetSeconds), amp: MODEL.majorAmplitude, half: MODEL.majorHalfWidthMin });
  if (culms.lower) events.push({ t: minutesLocal(culms.lower, utcOffsetSeconds), amp: MODEL.majorAmplitude, half: MODEL.majorHalfWidthMin });
  if (moonTimes.rise) events.push({ t: minutesLocal(moonTimes.rise, utcOffsetSeconds), amp: MODEL.minorAmplitude, half: MODEL.minorHalfWidthMin });
  if (moonTimes.set)  events.push({ t: minutesLocal(moonTimes.set, utcOffsetSeconds), amp: MODEL.minorAmplitude, half: MODEL.minorHalfWidthMin });

  const sunEventsMin = [];
  if (sunTimes.sunrise) sunEventsMin.push(minutesLocal(sunTimes.sunrise, utcOffsetSeconds));
  if (sunTimes.sunset)  sunEventsMin.push(minutesLocal(sunTimes.sunset, utcOffsetSeconds));

  for (const ev of events){
    ev.overlap = sunEventsMin.some(sm => circularMinDist(ev.t, sm, 1440) <= MODEL.overlapToleranceMin);
  }

  const hourlyScores = [];
  for (let h = 0; h < 24; h++){
    const centerMin = h*60 + 30;
    let sum = 0;
    for (const ev of events){
      const dist = circularMinDist(centerMin, ev.t, 1440);
      if (dist < ev.half){
        const contribution = ev.amp * (1 - dist/ev.half) * (ev.overlap ? MODEL.overlapBonus : 1);
        sum += contribution;
      }
    }
    const raw = (MODEL.baseline + sum) * kPhase;
    hourlyScores.push(clamp(raw, 0, 100));
  }

  return {
    hourlyScores,
    sunrise: sunTimes.sunrise, sunset: sunTimes.sunset,
    moonrise: moonTimes.rise, moonset: moonTimes.set,
    upperCulm: culms.upper, lowerCulm: culms.lower,
    illumination: illum.fraction, kPhase
  };
}

function circularMinDist(a, b, period){
  const d = Math.abs(a-b) % period;
  return Math.min(d, period-d);
}

/* =====================================================================
   ПОГОДНЫЙ МНОЖИТЕЛЬ
   ===================================================================== */
function pressureModifier(pressureArr, idx, windowHours){
  const lookback = Math.min(windowHours, idx);
  if (lookback === 0) return 1.0;
  const delta = pressureArr[idx] - pressureArr[idx - lookback];
  if (delta <= -3) return 1.18;
  if (delta < -1) return 1.10;
  if (delta <= 1) return 1.05;
  if (delta <= 3) return 0.95;
  return 0.80;
}

function windModifier(speedMs){
  if (speedMs >= 10) return 0.80;
  if (speedMs >= 5) return 1.00;
  return 1.05;
}

function precipModifier(mmPerHour){
  if (mmPerHour <= 0) return 1.0;
  if (mmPerHour <= 1) return 1.08;
  if (mmPerHour <= 4) return 0.90;
  return 0.65;
}

function tempModifier(tempArr, idx, windowHours){
  const lookback = Math.min(windowHours, idx);
  if (lookback === 0) return 1.0;
  const delta = Math.abs(tempArr[idx] - tempArr[idx - lookback]);
  return delta >= 5 ? 0.85 : 1.0;
}

function cloudModifier(cloudPct, isDaylight){
  if (!isDaylight) return 1.0;
  return 1.0 + (cloudPct/100) * 0.10;
}

/* =====================================================================
   ОСНОВНОЙ РАСЧЁТ: собираем всё в один плоский массив по часам
   ===================================================================== */
function computeForecast(weather, lat, lon){
  const n = weather.times.length;
  const utcOffsetSeconds = weather.utcOffsetSeconds;

  // группируем часы по календарным дням (в локальном времени точки)
  const dayMap = new Map(); // 'YYYY-MM-DD' -> [indices]
  weather.times.forEach((t, i) => {
    const dateKey = t.split('T')[0];
    if (!dayMap.has(dateKey)) dayMap.set(dateKey, []);
    dayMap.get(dateKey).push(i);
  });

  const solunarByDay = new Map();
  for (const dateKey of dayMap.keys()){
    const [y,m,d] = dateKey.split('-').map(Number);
    const dayStartUTC = new Date(Date.UTC(y, m-1, d, 0, 0, 0) - utcOffsetSeconds*1000);
    solunarByDay.set(dateKey, buildSolunarForDay(dayStartUTC, lat, lon, utcOffsetSeconds));
  }

  const finalScores = new Array(n).fill(0);
  const breakdown = new Array(n);

  for (let i = 0; i < n; i++){
    const dateKey = weather.times[i].split('T')[0];
    const hour = parseInt(weather.times[i].split('T')[1].split(':')[0], 10);
    const sol = solunarByDay.get(dateKey);
    const solunarScore = sol.hourlyScores[hour];

    const isDaylight = sol.sunrise && sol.sunset &&
      localTimeStringToUTCDate(weather.times[i], utcOffsetSeconds) >= sol.sunrise &&
      localTimeStringToUTCDate(weather.times[i], utcOffsetSeconds) <= sol.sunset;

    const mPressure = pressureModifier(weather.pressure, i, MODEL.pressureWindowHours);
    const mWind = windModifier(weather.wind[i]);
    const mTemp = tempModifier(weather.temp, i, MODEL.pressureWindowHours);
    const mPrecip = precipModifier(weather.precip[i]);
    const mCloud = cloudModifier(weather.cloud[i], isDaylight);
    let mWeather = mPressure * mWind * mTemp * mPrecip * mCloud;
    mWeather = clamp(mWeather, 0.5, 1.3);

    const month = parseInt(dateKey.split('-')[1], 10) - 1;
    const kSeason = MODEL.seasonByMonth[month];

    const score = clamp(Math.round(solunarScore * mWeather * kSeason), 0, 100);
    finalScores[i] = score;
    breakdown[i] = { solunarScore, mPressure, mWind, mTemp, mPrecip, mCloud, mWeather, kSeason };
  }

  return { scores: finalScores, breakdown, dayMap, solunarByDay };
}

/* =====================================================================
   ЛУЧШИЕ ОКНА (слоты)
   ===================================================================== */
function findBestSlots(weather, scores, nowIdx){
  const n = scores.length;
  const candidates = [];

  for (let i = Math.max(nowIdx,0); i < n; i++){
    const isPeak = scores[i] >= 60 &&
      (i === 0 || scores[i] >= scores[i-1]) &&
      (i === n-1 || scores[i] >= scores[i+1]);
    if (!isPeak) continue;

    const peakVal = scores[i];
    const threshold = peakVal * 0.78;
    let start = i, end = i;
    while (start > 0 && scores[start-1] >= threshold && (i-start) < 3) start--;
    while (end < n-1 && scores[end+1] >= threshold && (end-i) < 3) end++;

    candidates.push({ start, end, peak: peakVal, peakIdx: i });
  }

  candidates.sort((a,b) => b.peak - a.peak);

  const chosen = [];
  for (const c of candidates){
    const overlaps = chosen.some(o => !(c.end < o.start-1 || c.start > o.end+1));
    if (!overlaps) chosen.push(c);
    if (chosen.length >= 2) break;
  }
  chosen.sort((a,b) => a.start - b.start);

  return chosen.map(c => {
    const startTime = weather.times[c.start];
    const endTime = weather.times[Math.min(c.end+1, n-1)];
    const hoursUntil = Math.max(0, Math.round((c.start - nowIdx)));
    return {
      dateLabel: formatDateShort(startTime),
      timeRange: `${formatHour(startTime)} – ${formatHour(endTime)}`,
      durationH: (c.end - c.start + 1),
      peak: c.peak,
      hoursUntil
    };
  });
}

function formatHour(isoLocal){ return isoLocal.split('T')[1]; }
function formatDateShort(isoLocal){
  const [y,m,d] = isoLocal.split('T')[0].split('-').map(Number);
  return `${pad2(d)}/${pad2(m)}`;
}

/* =====================================================================
   РЕНДЕР
   ===================================================================== */
const state = { weather: null, scores: null, lat: null, lon: null, activeDayKey: null };

function setStatus(msg, isError){
  const el = $('#status-line');
  el.textContent = msg;
  el.classList.remove('hidden');
  el.classList.toggle('error', !!isError);
}
function clearStatus(){ $('#status-line').classList.add('hidden'); }

async function loadForecast(lat, lon, placeLabel){
  setStatus('Загружаю погоду и считаю солунарные периоды…');
  $('#main-card').classList.add('hidden');
  $('#slots-section').classList.add('hidden');
  $('#chart-section').classList.add('hidden');

  try{
    const weather = await fetchWeather(lat, lon);
    const { scores, breakdown, dayMap, solunarByDay } = computeForecast(weather, lat, lon);

    state.weather = weather;
    state.scores = scores;
    state.breakdown = breakdown;
    state.dayMap = dayMap;
    state.solunarByDayCache = solunarByDay;
    state.lat = lat; state.lon = lon;

    $('#resolved-place').textContent = placeLabel;
    clearStatus();
    renderNow();
    renderSlots();
    renderDayTabs();
  }catch(err){
    console.error(err);
    setStatus('Не получилось загрузить прогноз. Проверьте соединение и попробуйте ещё раз.', true);
  }
}

function nowIndex(){
  const now = new Date();
  // now.getTime() — это абсолютный UTC epoch; прибавляем смещение точки, чтобы
  // получить "местную стену времени" точки как UTC-дату для удобного парсинга
  const off = state.weather.utcOffsetSeconds;
  const localDate = new Date(now.getTime() + off*1000);
  const y = localDate.getUTCFullYear(), m = localDate.getUTCMonth()+1, d = localDate.getUTCDate(), h = localDate.getUTCHours();
  const key = `${y}-${pad2(m)}-${pad2(d)}T${pad2(h)}:00`;
  let idx = state.weather.times.indexOf(key);
  if (idx === -1) idx = 0;
  return { idx, minuteFrac: localDate.getUTCMinutes()/60 };
}

function renderNow(){
  const { idx, minuteFrac } = nowIndex();
  const cur = state.scores[idx];
  const next = state.scores[Math.min(idx+1, state.scores.length-1)];
  const interpolated = Math.round(cur + (next-cur)*minuteFrac);

  $('#main-card').classList.remove('hidden');
  $('#score-value').textContent = interpolated + '%';
  $('#score-value').style.color = scoreColor(interpolated);
  $('#score-label').textContent = categoryFor(interpolated);

  const ring = $('#gauge-ring');
  const circumference = 540.35;
  const offset = circumference * (1 - interpolated/100);
  requestAnimationFrame(() => {
    ring.style.stroke = scoreColor(interpolated);
    ring.style.strokeDashoffset = offset;
  });

  const sol = getSolunarForIdx(idx);
  const moonPct = sol ? Math.round(sol.illumination*100) : null;

  const b = state.breakdown[idx];
  const w = state.weather;
  const grid = $('#conditions-grid');
  grid.innerHTML = '';
  addCond(grid, 'Давление', Math.round(w.pressure[idx]) + ' мм рт.ст.');
  addCond(grid, 'Температура', Math.round(w.temp[idx]) + '°C');
  addCond(grid, 'Ветер', degToCompassRu(w.windDir[idx]) + ', ' + w.wind[idx].toFixed(1) + ' м/с');
  addCond(grid, 'Облачность', Math.round(w.cloud[idx]) + '%');
  addCond(grid, 'Осадки', w.precip[idx].toFixed(1) + ' мм/ч');
  addCond(grid, 'Фаза луны', moonEmoji(sol ? sol.illumination : 0.5) + ' ' + (moonPct!==null ? moonPct+'%' : '—'));
}

function degToCompassRu(deg){
  if (deg === undefined || deg === null || isNaN(deg)) return '—';
  const dirs = ['С','СВ','В','ЮВ','Ю','ЮЗ','З','СЗ'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

function getSolunarForIdx(idx){
  const dateKey = state.weather.times[idx].split('T')[0];
  return state.solunarByDayCache && state.solunarByDayCache.get(dateKey);
}

function moonEmoji(fraction){
  if (fraction < 0.05) return '🌑';
  if (fraction < 0.45) return '🌒';
  if (fraction < 0.55) return '🌓';
  if (fraction < 0.95) return '🌔';
  return '🌕';
}

function addCond(grid, label, value){
  const div = document.createElement('div');
  div.className = 'cond-item';
  div.innerHTML = `<div class="cond-label">${label}</div><div class="cond-value">${value}</div>`;
  grid.appendChild(div);
}

function renderSlots(){
  const { idx } = nowIndex();
  const slots = findBestSlots(state.weather, state.scores, idx);
  const list = $('#slots-list');
  list.innerHTML = '';

  if (!slots.length){
    $('#slots-section').classList.add('hidden');
    return;
  }
  $('#slots-section').classList.remove('hidden');

  slots.forEach((s, i) => {
    const el = document.createElement('div');
    el.className = 'slot-card';
    el.style.borderLeftColor = scoreColor(s.peak);
    el.innerHTML = `
      <div class="slot-rank">${i+1}</div>
      <div class="slot-main">
        <div class="slot-when">${s.dateLabel}, ${s.timeRange}</div>
        <div class="slot-meta">${s.hoursUntil === 0 ? 'сейчас' : 'через ' + s.hoursUntil + ' ч'} · ${s.durationH} ч · пик ${s.peak}%</div>
      </div>
      <div class="slot-score">
        <div class="pct" style="color:${scoreColor(s.peak)}">${s.peak}%</div>
        <div class="cat">${categoryFor(s.peak)}</div>
      </div>`;
    list.appendChild(el);
  });
}

function renderDayTabs(){
  const tabs = $('#day-tabs');
  tabs.innerHTML = '';
  const keys = Array.from(state.dayMap.keys()).slice(0,6);
  state.activeDayKey = state.activeDayKey && keys.includes(state.activeDayKey) ? state.activeDayKey : keys[0];

  keys.forEach(key => {
    const indices = state.dayMap.get(key);
    const peak = Math.max(...indices.map(i => state.scores[i]));
    const [y,m,d] = key.split('-').map(Number);
    const dow = WEEKDAYS[new Date(Date.UTC(y,m-1,d)).getUTCDay()];

    const tab = document.createElement('div');
    tab.className = 'day-tab' + (key === state.activeDayKey ? ' active' : '');
    tab.innerHTML = `<div class="dow">${dow}</div><div class="num">${d}</div><div class="bar" style="background:${scoreColor(peak)}"></div>`;
    tab.addEventListener('click', () => {
      state.activeDayKey = key;
      renderDayTabs();
      renderChart();
    });
    tabs.appendChild(tab);
  });

  $('#chart-section').classList.remove('hidden');
  renderChart();
}

/* =====================================================================
   ГРАФИК (canvas)
   ===================================================================== */
function renderChart(){
  const canvas = $('#chart-canvas');
  const wrap = canvas.parentElement;
  const dpr = window.devicePixelRatio || 1;
  const cssWidth = wrap.clientWidth - 20;
  const cssHeight = 220;
  canvas.width = cssWidth * dpr;
  canvas.height = cssHeight * dpr;
  canvas.style.width = cssWidth + 'px';
  canvas.style.height = cssHeight + 'px';
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0,0,cssWidth,cssHeight);

  const indices = state.dayMap.get(state.activeDayKey);
  const values = indices.map(i => state.scores[i]);
  const padL = 30, padR = 8, padT = 14, padB = 22;
  const plotW = cssWidth - padL - padR;
  const plotH = cssHeight - padT - padB;

  const stepX = plotW / (values.length - 1);
  const yFor = (v) => padT + plotH * (1 - v/100);
  const xFor = (idx) => padL + stepX * idx;

  // сетка
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.fillStyle = getCss('--text-faint');
  [0,25,50,75,100].forEach(v => {
    const y = yFor(v);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(cssWidth-padR, y); ctx.stroke();
    ctx.fillText(v, 2, y+3);
  });

  // градиентная заливка под линией
  const grad = ctx.createLinearGradient(0, padT, 0, padT+plotH);
  grad.addColorStop(0, 'rgba(33,230,168,0.35)');
  grad.addColorStop(0.5, 'rgba(243,185,77,0.18)');
  grad.addColorStop(1, 'rgba(255,107,107,0.05)');

  ctx.beginPath();
  values.forEach((v,i) => {
    const x = xFor(i), y = yFor(v);
    if (i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
  });
  ctx.lineTo(xFor(values.length-1), padT+plotH);
  ctx.lineTo(xFor(0), padT+plotH);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // линия
  ctx.beginPath();
  values.forEach((v,i) => {
    const x = xFor(i), y = yFor(v);
    if (i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
  });
  ctx.strokeStyle = getCss('--good');
  ctx.lineWidth = 2;
  ctx.stroke();

  // точки
  values.forEach((v,i) => {
    if (i % 3 !== 0 && i !== values.length-1) return;
    const x = xFor(i), y = yFor(v);
    ctx.beginPath();
    ctx.arc(x,y,3.5,0,Math.PI*2);
    ctx.fillStyle = scoreColor(v);
    ctx.fill();
  });

  // подписи часов
  ctx.fillStyle = getCss('--text-faint');
  ctx.textAlign = 'center';
  values.forEach((v,i) => {
    if (i % 3 !== 0) return;
    ctx.fillText(pad2(i)+':00', xFor(i), cssHeight-6);
  });
  ctx.textAlign = 'left';

  // интерактив: показать значение по тапу/движению
  const tooltip = $('#chart-tooltip');
  function handleMove(clientX){
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    let idx = Math.round((x - padL) / stepX);
    idx = clamp(idx, 0, values.length-1);
    tooltip.textContent = `${pad2(idx)}:00 — ${values[idx]}%`;
    tooltip.style.left = xFor(idx) + 'px';
    tooltip.style.top = yFor(values[idx]) + 'px';
    tooltip.classList.remove('hidden');
  }
  canvas.onmousemove = (e) => handleMove(e.clientX);
  canvas.onmouseleave = () => tooltip.classList.add('hidden');
  canvas.ontouchstart = canvas.ontouchmove = (e) => { handleMove(e.touches[0].clientX); };
  canvas.ontouchend = () => tooltip.classList.add('hidden');
}

window.addEventListener('resize', debounce(() => { if (state.scores) renderChart(); }, 200));

/* =====================================================================
   ПОИСК МЕСТА / АВТОПОДСКАЗКИ
   ===================================================================== */
const input = $('#place-input');
const suggestionsEl = $('#suggestions');
let currentSuggestions = [];

const runSearch = debounce(async () => {
  const q = input.value.trim();
  if (q.length < 2){ suggestionsEl.classList.add('hidden'); return; }
  try{
    currentSuggestions = await searchPlaces(q);
    renderSuggestions();
  }catch(e){ console.error(e); }
}, 400);

input.addEventListener('input', runSearch);
input.addEventListener('focus', () => { if (currentSuggestions.length) suggestionsEl.classList.remove('hidden'); });
document.addEventListener('click', (e) => {
  if (!e.target.closest('.search-field')) suggestionsEl.classList.add('hidden');
});

function renderSuggestions(){
  suggestionsEl.innerHTML = '';
  if (!currentSuggestions.length){ suggestionsEl.classList.add('hidden'); return; }
  currentSuggestions.forEach(s => {
    const li = document.createElement('li');
    li.textContent = s.label;
    li.addEventListener('click', () => {
      input.value = s.label;
      suggestionsEl.classList.add('hidden');
      loadForecast(s.lat, s.lon, s.label);
    });
    suggestionsEl.appendChild(li);
  });
  suggestionsEl.classList.remove('hidden');
}

/* =====================================================================
   ГЕОЛОКАЦИЯ
   ===================================================================== */
$('#locate-btn').addEventListener('click', () => {
  if (!navigator.geolocation){
    setStatus('Геолокация не поддерживается этим браузером.', true);
    return;
  }
  const btn = $('#locate-btn');
  btn.classList.add('working');
  setStatus('Определяю местоположение…');

  navigator.geolocation.getCurrentPosition(async (pos) => {
    const { latitude, longitude } = pos.coords;
    let label = `${latitude.toFixed(3)}, ${longitude.toFixed(3)}`;
    try{ label = await reverseGeocode(latitude, longitude); }catch(e){ /* оставляем координаты */ }
    input.value = label;
    btn.classList.remove('working');
    loadForecast(latitude, longitude, label);
  }, (err) => {
    btn.classList.remove('working');
    setStatus('Не удалось получить геолокацию: ' + (err.message || 'доступ запрещён') + '.', true);
  }, { enableHighAccuracy: true, timeout: 10000 });
});

/* =====================================================================
   СТАРТ: намеренно без восстановления состояния.
   Каждое обновление страницы — чистый лист: место не запоминается,
   прогноз не хранится, никакого локального кэша данных.
   ===================================================================== */
(function init(){
  // подчистка данных, оставшихся от прежних версий приложения (localStorage)
  try{ localStorage.removeItem('fish_last_place'); }catch(e){}
  setStatus('Укажите населённый пункт или нажмите на значок геолокации.');
})();

/* =====================================================================
   SERVICE WORKER
   Регистрируется только чтобы приложение можно было установить на экран
   (критерий PWA), но ничего не кэширует — см. sw.js. Заодно вычищаем
   кэши, оставшиеся от прежних версий, где кэширование было включено.
   ===================================================================== */
if ('caches' in window){
  caches.keys().then((keys) => keys.forEach((k) => caches.delete(k)));
}
if ('serviceWorker' in navigator){
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
