-- AI usage desktop widget for Rainmeter.
-- Reads the sync file (GitHub Gist) that the Chrome extension uploads.
-- This file is kept ASCII-only; Korean text lives in AIUsage.ini variables
-- and is referenced as #VAR# (meters use DynamicVariables=1).

local json
local W = 260
local MAX_ROWS = 6
local data, status = nil, nil

local COLORS = {
  claude = '224,128,94,255',
  chatgpt = '47,195,155,255',
  warn = '230,150,30,255',
  bad = '226,80,80,255',
}

local KNOWN = {
  five_hour = 'L_five_hour', seven_day = 'L_seven_day', seven_day_opus = 'L_seven_day_opus',
  seven_day_sonnet = 'L_seven_day_sonnet', seven_day_oauth_apps = 'L_seven_day_oauth_apps',
  primary = 'L_primary', secondary = 'L_secondary',
}

local function bang(...) SKIN:Bang(...) end
local function set(meter, opt, val) bang('!SetOption', meter, opt, tostring(val)) end
local function nowMs() return os.time() * 1000 end

-- ---------- base64 (connection code) ----------
local B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
local function b64decode(s)
  s = s:gsub('%-', '+'):gsub('_', '/'):gsub('[^%w%+/]', '')
  local bits = s:gsub('.', function(c)
    local v = B64:find(c, 1, true) - 1
    local r = ''
    for i = 6, 1, -1 do r = r .. ((math.floor(v / 2 ^ (i - 1)) % 2 == 1) and '1' or '0') end
    return r
  end)
  return (bits:gsub('%d%d%d?%d?%d?%d?%d?%d?', function(x)
    if #x ~= 8 then return '' end
    local c = 0
    for i = 1, 8 do if x:sub(i, i) == '1' then c = c + 2 ^ (8 - i) end end
    return string.char(c)
  end))
end

function ParseConnectCode(code)
  local b = tostring(code or ''):match('AIUT1%.([%w_%-]+)')
  if not b then return nil end
  local ok, j = pcall(json.decode, b64decode(b))
  if ok and type(j) == 'table' and j.t and j.g then return j.t, j.g end
  return nil
end

-- ---------- formatting (returns text with #U_*# unit variables) ----------
local function fmtLeft(ms)
  local m = math.ceil(ms / 60000)
  if m <= 0 then return '' end
  local d, h, mm = math.floor(m / 1440), math.floor((m % 1440) / 60), m % 60
  if d > 0 then return d .. '#U_d# ' .. h .. '#U_h# #U_left#' end
  if h > 0 then return h .. '#U_h# ' .. mm .. '#U_m# #U_left#' end
  return mm .. '#U_m# #U_left#'
end

local function fmtAgo(t)
  if not t then return '' end
  local m = math.floor((nowMs() - t) / 60000 + 0.5)
  if m < 1 then return '#U_now#' end
  if m < 60 then return m .. '#U_m# #U_ago#' end
  if m < 1440 then return math.floor(m / 60) .. '#U_h# #U_ago#' end
  return math.floor(m / 1440) .. '#U_d# #U_ago#'
end

local function label(l)
  local v = KNOWN[l.key]
  if v then return '#' .. v .. '#' end
  return (tostring(l.key):gsub('[^%w_ ]', ''))
end

-- ---------- layout ----------
local function row(i, y, svc, l)
  local now = nowMs()
  local expired = l.resetsAt and l.resetsAt <= now
  local pct = expired and 0 or math.max(0, math.min(100, tonumber(l.utilization) or 0))
  local color = pct >= 90 and COLORS.bad or pct >= 70 and COLORS.warn or COLORS[svc]
  local track = W - 24
  for _, m in ipairs({ 'MeterLabel', 'MeterReset', 'MeterValue' }) do set(m .. i, 'Y', y) end
  set('MeterLabel' .. i, 'Text', label(l))
  set('MeterReset' .. i, 'Text', (l.resetsAt and not expired) and fmtLeft(l.resetsAt - now) or '')
  set('MeterValue' .. i, 'Text', math.floor(pct + 0.5) .. '%')
  set('MeterValue' .. i, 'FontColor', (pct >= 70) and color or '255,255,255,240')
  set('MeterTrack' .. i, 'Y', y + 19)
  set('MeterBar' .. i, 'Y', y + 19)
  local w = math.max(pct > 0 and 4 or 0, math.floor(track * pct / 100))
  set('MeterBar' .. i, 'Shape', 'Rectangle 0,0,' .. math.max(w, 0.1) .. ',5,2.5 | Fill Color ' .. color .. ' | StrokeWidth 0')
  bang('!ShowMeterGroup', 'Row' .. i)
  if w == 0 then bang('!HideMeter', 'MeterBar' .. i) end
  return y + 32
end

function Layout()
  local y = 32
  local used = 0

  if status then
    set('MeterStatus', 'Y', y); set('MeterStatus', 'Text', status)
    bang('!ShowMeter', 'MeterStatus'); y = y + 20
  else
    bang('!HideMeter', 'MeterStatus')
  end

  local claude = data and data.claude and data.claude.limits or {}
  local gpt = data and data.chatgpt or {}
  local gptLimits = gpt.limits or {}

  set('MeterAgo', 'Text', data and fmtAgo(data.updatedAt) or '')

  local function note(meter, text)
    if text then
      set(meter, 'Y', y); set(meter, 'Text', text); bang('!ShowMeter', meter); y = y + 18
    else
      bang('!HideMeter', meter)
    end
  end

  if data then
    -- Claude: show the reason when there are no values
    set('MeterHeadClaude', 'Y', y); bang('!ShowMeter', 'MeterHeadClaude'); y = y + 18
    for _, l in ipairs(claude) do
      if used >= MAX_ROWS then break end
      used = used + 1; y = row(used, y, 'claude', l)
    end
    local cNote = nil
    if #claude == 0 then cNote = (data.claude and data.claude.error) and '#T_claude_err#' or '#T_claude_none#' end
    note('MeterNoteClaude', cNote)
  else
    bang('!HideMeter', 'MeterHeadClaude'); bang('!HideMeter', 'MeterNoteClaude')
  end

  local events = gpt.events or {}
  if data then
    set('MeterHeadGPT', 'Y', y); bang('!ShowMeter', 'MeterHeadGPT'); y = y + 18
    for _, l in ipairs(gptLimits) do
      if used >= MAX_ROWS then break end
      used = used + 1; y = row(used, y, 'chatgpt', l)
    end
    local gNote = nil
    if gpt.source ~= 'history' then gNote = '#T_gpt_old#'
    elseif gpt.error then gNote = '#T_gpt_err#'
    elseif not gpt.fetchedAt then gNote = '#T_gpt_none#' end
    note('MeterNoteGPT', gNote)
    -- message counts from conversation history
    local now = nowMs()
    local t = os.date('*t')
    local midnight = os.time({ year = t.year, month = t.month, day = t.day, hour = 0, min = 0, sec = 0 }) * 1000
    local n3, nToday = 0, 0
    for _, e in ipairs(events) do
      local ts = tonumber(e[1]) or 0
      if ts > now - 3 * 3600000 then n3 = n3 + 1 end
      if ts >= midnight then nToday = nToday + 1 end
    end
    set('MeterMsg', 'Y', y)
    set('MeterMsg', 'Text', '#L_msg3h# ' .. n3 .. '#U_cnt#   #L_today# ' .. nToday .. '#U_cnt#')
    bang('!ShowMeter', 'MeterMsg'); y = y + 20
  else
    bang('!HideMeter', 'MeterHeadGPT'); bang('!HideMeter', 'MeterMsg'); bang('!HideMeter', 'MeterNoteGPT')
  end

  for i = used + 1, MAX_ROWS do bang('!HideMeterGroup', 'Row' .. i) end

  local h = y + 6
  set('MeterBg', 'Shape', 'Rectangle 0,0,' .. W .. ',' .. h .. ',10 | Fill Color #BgColor# | StrokeWidth 0')
  bang('!UpdateMeter', '*')
  bang('!Redraw')
end

-- ---------- Rainmeter callbacks ----------
function Initialize()
  json = dofile(SKIN:ReplaceVariables('#@#') .. 'json.lua')
  W = tonumber(SKIN:GetVariable('W')) or 260
  if (SKIN:GetVariable('Token') or '') == '' or (SKIN:GetVariable('GistId') or '') == '' then
    status = '#T_setup#'
  else
    status = '#T_loading#'
    bang('!EnableMeasure', 'MeasureWeb')
    bang('!CommandMeasure', 'MeasureWeb', 'Update')
  end
  Layout()
end

function Update()
  Layout()
  return ''
end

function OnData()
  local raw = SKIN:GetMeasure('MeasureWeb'):GetStringValue()
  local ok, g = pcall(json.decode, raw)
  if not ok or type(g) ~= 'table' then status = '#T_err_parse#'; Layout(); return end
  if g.message then
    status = (tostring(g.message):find('credentials') and '#T_err_token#') or '#T_err_gist#'
    Layout(); return
  end
  local f = g.files and g.files['ai-usage.json']
  if not f or not f.content then status = '#T_err_nofile#'; Layout(); return end
  local ok2, d = pcall(json.decode, f.content)
  if not ok2 or type(d) ~= 'table' then status = '#T_err_parse#'; Layout(); return end
  data, status = d, nil
  Layout()
end

function OnError()
  status = '#T_err_conn#'
  Layout()
end

function Connect(code)
  local token, gist = ParseConnectCode(code)
  if not token then status = '#T_err_code#'; Layout(); return end
  local inc = SKIN:ReplaceVariables('#@#') .. 'Settings.inc'
  bang('!WriteKeyValue', 'Variables', 'Token', token, inc)
  bang('!WriteKeyValue', 'Variables', 'GistId', gist, inc)
  bang('!Refresh')
end
