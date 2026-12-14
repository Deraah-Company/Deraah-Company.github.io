(function () {
  const realFetch = window.fetch.bind(window);
  let corePromise = null;
  let extraPromise = null;
  let extraIndexed = null;

  const SESSION_KEY = 'dl2027_session_user';
  const STATE_KEY = 'dl2027_mutations_v1';

  function loadCore() {
    if (!corePromise) corePromise = realFetch('/data/core.json').then((r) => r.json());
    return corePromise;
  }
  function loadExtra() {
    if (!extraPromise) {
      extraPromise = realFetch('/data/extra.json').then((r) => r.json()).then((d) => {
        const ratingsByP = {}, kpisByP = {}, testsByP = {}, histByP = {}, visitsByP = {}, visitsByV = {}, visitsById = {}, vaByVisit = {}, evalByP = {}, grantsByP = {}, grantsByS = {};
        for (const r of d.ratings) (ratingsByP[r.player_id] ||= []).push(r);
        for (const k of d.kpis) (kpisByP[k.player_id] ||= []).push(k);
        for (const t of d.tests) (testsByP[t.player_id] ||= []).push(t);
        for (const h of d.hist) (histByP[h.player_id] ||= []).push(h);
        for (const x of d.visitAxes) {
          let ans = {};
          try { ans = typeof x.answers === 'string' ? JSON.parse(x.answers || '{}') : (x.answers || {}); } catch {}
          (vaByVisit[x.visit_id] ||= []).push({ axis: x.axis, score: Math.round(x.score), n: x.n, before: Math.round(x.before), after: Math.round(x.after), answers: ans });
        }
        for (const v of d.visits) {
          v.axes = vaByVisit[v.id] || [];
          v.trend = v.ovr_after > v.ovr_before + 0.5 ? 'up' : v.ovr_after < v.ovr_before - 0.5 ? 'down' : 'flat';
          (visitsByP[v.player_id] ||= []).push(v);
          if (v.visitor_id) (visitsByV[v.visitor_id] ||= []).push(v);
          visitsById[v.id] = v;
        }
        for (const e of d.evalRows) evalByP[e.id] = e;
        for (const g of d.grants) {
          if (g.target === 'player') (grantsByP[g.target_id] ||= []).push(g);
          else (grantsByS[g.target_id] ||= []).push(g);
        }
        extraIndexed = {
          evalMeta: d.evalMeta, evalRows: d.evalRows, evalByP,
          playersMeta: d.playersMeta, ratingsByP, kpisByP, testsByP, histByP,
          visitsByP, visitsByV, visitsById, vaByVisit, grantsByP, grantsByS
        };
        return extraIndexed;
      });
    }
    return extraPromise;
  }

  function jsonRes(obj, status = 200) {
    return new Response(JSON.stringify(obj), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8' }
    });
  }

  function kpiCalc(k, atvTarget = 230) {
    const c01 = (x) => Math.max(0, Math.min(1, x));
    const achv = k.target > 0 ? k.sales / k.target : 0;
    const atv = k.invoices > 0 ? k.sales / k.invoices : 0;
    const aip = k.pieces > 0 ? k.sales / k.pieces : 0;
    const upt = k.invoices > 0 ? k.pieces / k.invoices : 0;
    const atv_pct = k.atv_pct != null ? c01(k.atv_pct) : c01(1 - (atvTarget - atv) / 100);
    const aip_pct = Math.min(1 - (107 - aip) / 100, 1);
    const upt_pct = c01(1 - (2.1 - upt));
    const p_achv = achv >= 1 ? 0.2 : Math.max(0, achv * 0.2);
    const p_upt = upt_pct >= 1 ? 0.1 : Math.max(0, upt_pct * 0.1);
    const p_atv = atv_pct >= 1 ? 0.1 : Math.max(0, atv_pct * 0.1);
    const p_aip = aip_pct >= 1 ? 0.1 : Math.max(0, aip_pct * 0.1);
    return { ...k, achv, atv, aip, upt, atv_pct, aip_pct, upt_pct, p_achv, p_upt, p_atv, p_aip, total: p_achv + p_upt + p_atv + p_aip, atv_target: atvTarget };
  }

  function confOf(v) { return Math.round(Math.max(0, Math.min(100, 100 * (1 - Math.sqrt(v || 225) / 20)))); }
  function nextTierInfo(ovr) {
    const r = Math.round(ovr || 60);
    if (r < 64) return { ovr_left: 64 - r, next_tier: 'فضية' };
    if (r < 72) return { ovr_left: 72 - r, next_tier: 'ذهبية' };
    if (r < 80) return { ovr_left: 80 - r, next_tier: 'نخبة' };
    if (r < 88) return { ovr_left: 88 - r, next_tier: 'أسطورية' };
    return { ovr_left: 0, next_tier: '' };
  }
  function rankOf(ranks, xp, floor = 0) {
    let i = 0;
    for (let j = 0; j < ranks.length; j++) if (xp >= ranks[j].min) i = j;
    i = Math.max(i, Math.min(floor || 0, ranks.length - 1));
    const cur = ranks[i], next = ranks[i + 1];
    const span = next ? next.min - cur.min : 1;
    const into = next ? Math.max(0, Math.min(span, xp - cur.min)) : span;
    const level = next ? Math.min(3, Math.floor((3 * into) / span) + 1) : 3;
    return {
      index: i, key: cur.key, name: cur.name, level, xp,
      next: next ? next.min : null, next_name: next ? next.name : '',
      xp_left: next ? Math.max(0, next.min - xp) : 0,
      progress: next ? into / span : 1,
      granted: (floor || 0) > 0 && floor >= i && xp < cur.min,
      reward: cur.reward || '', next_reward: next ? (next.reward || '') : ''
    };
  }

  function getSession(core) {
    const uname = localStorage.getItem(SESSION_KEY);
    if (!uname) return null;
    if (uname === 'admin') {
      const adm = core.staff.find((s) => s.role === 'admin') || { id: 92, name: 'مدير التدريب', role: 'admin', xp: 0, rank: core.ranks.players[0]?.rank };
      return { ...adm, username: 'admin' };
    }
    const roleMap = { manager: 'manager', supervisor: 'supervisor', trainer: 'trainer' };
    const r = roleMap[uname];
    const st = core.staff.find((s) => s.username === uname) || (r ? core.staff.find((s) => s.role === r) : null);
    return st ? { ...st, username: uname } : null;
  }

  async function buildPlayerProfile(core, ex, pid, pub = false) {
    const card = core.players.find((p) => p.id === pid);
    if (!card) return null;
    const pm = ex.playersMeta[String(pid)] || {};
    const reg = core.home.regions.find((r) => r.id === card.region_id);
    const atvT = reg?.atv_target || 230;
    const rlist = ex.ratingsByP[pid] || [];
    const rmap = Object.fromEntries(rlist.map((r) => [r.axis, r]));
    const visits = (ex.visitsByP[pid] || []).slice();
    const axes = core.meta.axes.map((a) => {
      const r = rmap[a.code];
      const hist = [];
      for (const v of visits.slice().reverse()) {
        const va = (v.axes || []).find((x) => x.axis === a.code);
        if (va) hist.push({ visit_id: v.id, after: va.after, before: va.before, score: va.score });
      }
      return { code: a.code, value: r ? Math.round(r.mu) : 60, n: r?.n || 0, at: r?.at || null, confidence: r ? confOf(r.var) : 0, history: hist };
    });
    const kpis = (ex.kpisByP[pid] || []).map((k) => kpiCalc(k, atvT));
    const tests = ex.testsByP[pid] || [];
    const hist = ex.histByP[pid] || [];
    const ev = ex.evalByP[pid] || null;
    const regPlayers = core.players.filter((p) => p.region_id === card.region_id);
    const regPos = regPlayers.filter((p) => p.ovr > card.ovr).length + 1;
    const rk = rankOf(core.meta.ranks, card.xp || 0, pm.rank_floor || 0);
    const nt = nextTierInfo(card.ovr);
    const anoms = pub ? [] : core.anomalies.alerts.filter((a) => a.player_id === pid);
    return {
      player: {
        ...card, rank: rk, hired: pm.hired, share: pub ? undefined : pm.share,
        region_position: regPos, avg_conf: Math.round(axes.reduce((s, a) => s + a.confidence, 0) / axes.length),
        nationality: pm.nationality, status: pm.status, prev_eval: pm.prev_eval, atv_target: atvT,
        xp_left: rk.xp_left, next_rank: rk.next_name, next_rank_reward: rk.next_reward,
        ovr_left: nt.ovr_left, next_tier: nt.next_tier
      },
      axes, hist, kpis, tests, eval: ev, anomalies: anoms,
      visits: visits.map((v) => pub ? { ...v, axes: (v.axes || []).map((x) => ({ ...x, answers: {} })) } : v),
      assignments: core.assignments.filter((a) => a.player_id === pid),
      reports: core.reports.filter((r) => r.player_id === pid),
      grants: ex.grantsByP[pid] || []
    };
  }

  async function handleApi(urlStr, init = {}) {
    const u = new URL(urlStr, location.origin);
    const path = u.pathname;
    const method = (init.method || 'GET').toUpperCase();
    const core = await loadCore();
    const body = init.body ? JSON.parse(init.body) : {};

    if (path === '/api/health') return jsonRes({ ok: true });
    if (path === '/api/meta') return jsonRes(core.meta);

    if (path === '/api/login' && method === 'POST') {
      const uname = String(body.username || '').trim().toLowerCase();
      const pw = String(body.password || '');
      const allowed = ['admin', 'manager', 'supervisor', 'trainer'];
      if (!allowed.includes(uname) || pw !== 'Deraah@2027') {
        return jsonRes({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة (جرب admin / Deraah@2027)' }, 401);
      }
      localStorage.setItem(SESSION_KEY, uname);
      return jsonRes({ ok: true });
    }
    if (path === '/api/logout' && method === 'POST') {
      localStorage.removeItem(SESSION_KEY);
      return jsonRes({ ok: true });
    }

    // Public share link
    let m = path.match(/^\/api\/public\/p\/([^/]+)$/);
    if (m && method === 'GET') {
      const ex = await loadExtra();
      const entry = Object.values(ex.playersMeta).find((x) => x.share === m[1]);
      if (!entry) return jsonRes({ error: 'الرابط غير صالح' }, 404);
      const prof = await buildPlayerProfile(core, ex, entry.id, true);
      return jsonRes(prof);
    }
    m = path.match(/^\/api\/public\/p\/([^/]+)\/report$/);
    if (m && method === 'POST') {
      const ex = await loadExtra();
      const entry = Object.values(ex.playersMeta).find((x) => x.share === m[1]);
      if (!entry) return jsonRes({ error: 'الرابط غير صالح' }, 404);
      const pl = core.players.find((p) => p.id === entry.id);
      core.reports.unshift({
        id: Date.now(), player_id: pl.id, pname: pl.name, region_id: pl.region_id, region: pl.region, coach: pl.coach,
        kind: body.kind, visit_id: body.visit_id || null, axis: body.axis || null,
        reasons: body.reasons || [], survey: body.survey || [], comment: body.comment || '',
        status: 'new', review_step: 1, created: new Date().toISOString().slice(0, 19).replace('T', ' ')
      });
      return jsonRes({ ok: true });
    }

    const me = getSession(core);
    if (!me) return jsonRes({ error: 'سجّل الدخول أولًا' }, 401);

    if (path === '/api/me') {
      const openA = core.assignments.filter((a) => a.visitor_id === me.id && a.status === 'open').length;
      const newRep = (me.role === 'admin' || me.role === 'manager')
        ? core.reports.filter((r) => r.status === 'new' && (me.role === 'admin' || r.region_id === me.region_id)).length
        : 0;
      const anCnt = core.anomalies.alerts.filter((a) =>
        me.role === 'admin' || me.role === 'trainer' || (me.role === 'manager' && a.region_id === me.region_id) || (me.role === 'supervisor' && a.visitor_name === me.name)
      ).length;
      return jsonRes({ ...me, open_assignments: openA, new_reports: newRep, anomaly_alerts: anCnt });
    }

    if (path === '/api/home') return jsonRes(core.home);
    if (path === '/api/rankings') return jsonRes(core.rankings);
    if (path === '/api/ranks') return jsonRes(core.ranks);

    if (path === '/api/anomalies') {
      let alerts = core.anomalies.alerts;
      const regQ = u.searchParams.get('region');
      const plQ = u.searchParams.get('player');
      if (me.role === 'manager') alerts = alerts.filter((a) => a.region_id === me.region_id);
      if (regQ) alerts = alerts.filter((a) => String(a.region_id) === regQ);
      if (plQ) alerts = alerts.filter((a) => String(a.player_id) === plQ);
      const summary = { total: alerts.length, high: 0, medium: 0, low: 0 };
      const by_type = {};
      for (const a of alerts) { summary[a.severity] = (summary[a.severity] || 0) + 1; by_type[a.type] = (by_type[a.type] || 0) + 1; }
      return jsonRes({ alerts, summary, by_type });
    }

    m = path.match(/^\/api\/regions\/(\d+)$/);
    if (m) {
      const rd = core.regionDetails[m[1]];
      return rd ? jsonRes(rd) : jsonRes({ error: 'الإقليم غير موجود' }, 404);
    }

    m = path.match(/^\/api\/clubs\/(\d+)$/);
    if (m) {
      const cd = core.clubDetails[m[1]];
      return cd ? jsonRes(cd) : jsonRes({ error: 'الفريق غير موجود' }, 404);
    }

    if (path === '/api/players') {
      let list = core.players;
      const q = (u.searchParams.get('q') || '').trim().toLowerCase();
      const reg = u.searchParams.get('region');
      const club = u.searchParams.get('club');
      const lim = Math.min(600, Number(u.searchParams.get('limit')) || 60);
      if (q) list = list.filter((p) => (p.name || '').toLowerCase().includes(q) || String(p.emp_no || '').includes(q) || (p.showroom || '').toLowerCase().includes(q));
      if (reg) list = list.filter((p) => String(p.region_id) === reg);
      if (club) list = list.filter((p) => String(p.club_id) === club);
      return jsonRes(list.slice(0, lim));
    }

    m = path.match(/^\/api\/players\/(\d+)$/);
    if (m) {
      const ex = await loadExtra();
      const prof = await buildPlayerProfile(core, ex, Number(m[1]), false);
      return prof ? jsonRes(prof) : jsonRes({ error: 'اللاعب غير موجود' }, 404);
    }

    m = path.match(/^\/api\/visits\/(\d+)$/);
    if (m) {
      const ex = await loadExtra();
      const v = ex.visitsById[Number(m[1])];
      if (!v) return jsonRes({ error: 'غير موجود' }, 404);
      const pl = core.players.find((p) => p.id === v.player_id);
      return jsonRes({ ...v, pname: pl?.name || '' });
    }

    if (path === '/api/visits' && method === 'POST') {
      const ex = await loadExtra();
      const pl = core.players.find((p) => p.id === Number(body.player_id));
      if (!pl) return jsonRes({ error: 'اللاعب غير موجود' }, 404);
      const before = pl.ovr;
      const results = [];
      const lvlVals = core.meta.level_value || [0, 0.33, 0.75, 1];
      for (const [ax, ans] of Object.entries(body.axes || {})) {
        const qs = core.meta.questions.filter((q) => q.axis === ax);
        let ss = 0, sw = 0, n = 0;
        for (const q of qs) {
          const val = ans[String(q.ord)];
          if (val == null || val === '') continue;
          const v = Number(val);
          let sc = 0;
          if (q.kind === 'yesno') sc = v >= 1 ? 1 : 0;
          else if (q.kind === 'scale5') sc = Math.max(0, Math.min(1, (v - 1) / 4));
          else if (q.kind === 'pct' || q.kind === 'ratio') sc = Math.max(0, Math.min(1, v / 100));
          else if (q.kind === 'count') sc = v >= 3 ? 1 : v >= 1 ? 0.5 : 0;
          else if (q.kind === 'quiz3') sc = Math.max(0, Math.min(1, v / 3));
          else if (q.kind === 'laer') sc = Math.max(0, Math.min(1, v / 4));
          else if (q.kind === 'lvl4') sc = lvlVals[Math.max(0, Math.min(3, Math.round(v) - 1))];
          else sc = Math.max(0, Math.min(1, v));
          ss += sc * q.weight; sw += q.weight; n++;
        }
        if (n >= 2) {
          const score = Math.round(30 + 69 * (ss / sw));
          const rlist = (ex.ratingsByP[pl.id] ||= []);
          let rr = rlist.find((x) => x.axis === ax);
          const bMu = rr ? Math.round(rr.mu) : 60;
          const aMu = Math.round(bMu + 0.35 * (score - bMu));
          if (rr) { rr.mu = aMu; rr.n++; rr.at = body.date || new Date().toISOString().slice(0, 10); }
          else rlist.push({ player_id: pl.id, axis: ax, mu: aMu, var: 120, n: 1, at: body.date || new Date().toISOString().slice(0, 10) });
          results.push({ axis: ax, score, n, before: bMu, after: aMu, answers: ans });
        }
      }
      if (!results.length) return jsonRes({ error: 'أجب على سؤالين على الأقل في محور واحد' }, 400);
      const improved = results.filter((r) => r.after > r.before).length;
      const delta = Math.round(results.reduce((s, r) => s + (r.after - r.before), 0) / Math.max(3, results.length));
      const after = Math.max(30, Math.min(99, before + delta));
      const xpPlayer = 60 + 15 * results.length + 25 * improved;
      pl.prev = before; pl.ovr = after; pl.xp += xpPlayer; pl.visits = (pl.visits || 0) + 1;
      const vid = Date.now();
      const visitObj = {
        id: vid, player_id: pl.id, visitor_id: me.id, kind: me.role === 'trainer' ? 'training' : 'supervisor',
        date: body.date || new Date().toISOString().slice(0, 10), created: new Date().toISOString().slice(0, 19).replace('T', ' '),
        backdated: 0, summary: body.summary || '', goal: body.goal || '', ovr_before: before, ovr_after: after,
        xp: xpPlayer, improved, vname: me.name, vrole: me.role, axes: results,
        trend: after > before ? 'up' : after < before ? 'down' : 'flat'
      };
      (ex.visitsByP[pl.id] ||= []).unshift(visitObj);
      ex.visitsById[vid] = visitObj;
      return jsonRes({ id: vid, before, after, trend: visitObj.trend, backdated: 0, xp: { player: xpPlayer, visitor: 50 + 10 * results.length, manager: 10 }, results });
    }

    if (path === '/api/staff') {
      const role = u.searchParams.get('role');
      return jsonRes(role ? core.staff.filter((s) => s.role === role) : core.staff);
    }

    m = path.match(/^\/api\/staff\/(\d+)$/);
    if (m) {
      const ex = await loadExtra();
      const sid = Number(m[1]);
      const st = core.staff.find((s) => s.id === sid);
      if (!st) return jsonRes({ error: 'غير موجود' }, 404);
      const visits = (ex.visitsByV[sid] || []).slice(0, 60).map((v) => {
        const pl = core.players.find((p) => p.id === v.player_id);
        return { ...v, pid: v.player_id, pname: pl?.name || '', axes: (v.axes || []).map((a) => a.axis).join(',') };
      });
      const teamPl = st.role === 'manager' ? core.players.filter((p) => p.region_id === st.region_id) : st.role === 'supervisor' ? core.players.filter((p) => p.club_id === st.id) : [];
      const avgOvr = teamPl.length ? Math.round(teamPl.reduce((s, p) => s + p.ovr, 0) / teamPl.length) : 65;
      return jsonRes({
        staff: {
          ...st, visits: visits.length, visits30: Math.min(visits.length, 24), gain: 0.8, backdated: 0,
          players_seen: new Set(visits.map((v) => v.player_id)).size, assign_done: 4, assign_total: 5, assign_ontime: 4,
          team: teamPl.length ? { players: teamPl.length, ovr: avgOvr, stars: Math.max(1, Math.min(5, Math.round(((avgOvr - 50) / 7) * 2) / 2)) } : null
        },
        visits,
        assignments: core.assignments.filter((a) => a.visitor_id === sid),
        grants: ex.grantsByS[sid] || []
      });
    }

    if (path === '/api/reports' && method === 'GET') {
      return jsonRes(me.role === 'manager' ? core.reports.filter((r) => r.region_id === me.region_id) : core.reports);
    }

    m = path.match(/^\/api\/reports\/(\d+)\/step$/);
    if (m && method === 'POST') {
      const r = core.reports.find((x) => x.id === Number(m[1]));
      if (!r) return jsonRes({ error: 'غير موجود' }, 404);
      r.review_step = Math.max(1, Math.min(5, Number(body.step) || 1));
      if (body.note) r.admin_note = body.note;
      return jsonRes({ ok: true, review_step: r.review_step });
    }

    m = path.match(/^\/api\/reports\/(\d+)\/decide$/);
    if (m && method === 'POST') {
      const r = core.reports.find((x) => x.id === Number(m[1]));
      if (!r) return jsonRes({ error: 'غير موجود' }, 404);
      r.status = body.approve ? 'approved' : 'rejected';
      r.review_step = 5;
      r.admin_note = body.note || '';
      r.decided = new Date().toISOString().slice(0, 19).replace('T', ' ');
      r.decided_name = me.name;
      return jsonRes({ ok: true, assignment_id: null });
    }

    if (path === '/api/assignments' && method === 'GET') {
      return jsonRes(core.assignments);
    }
    if (path === '/api/assignments' && method === 'POST') {
      const pl = core.players.find((p) => p.id === Number(body.player_id));
      const vis = core.staff.find((s) => s.id === Number(body.visitor_id));
      const id = Date.now();
      core.assignments.unshift({
        id, player_id: pl?.id, pname: pl?.name || '', showroom: pl?.showroom || '',
        visitor_id: vis?.id, vname: vis?.name || '', vrole: vis?.role || 'supervisor',
        axes: body.axes || [], due: body.due || new Date().toISOString().slice(0, 10),
        note: body.note || '', status: 'open', by_name: me.name
      });
      return jsonRes({ id });
    }
    m = path.match(/^\/api\/assignments\/(\d+)\/cancel$/);
    if (m && method === 'POST') {
      const a = core.assignments.find((x) => x.id === Number(m[1]));
      if (a) a.status = 'cancelled';
      return jsonRes({ ok: true });
    }

    if (path === '/api/grants' && method === 'POST') {
      const ex = await loadExtra();
      const target = body.target === 'staff' ? 'staff' : 'player';
      const tid = Number(body.target_id);
      const xp = Number(body.xp) || 0;
      let tname = '';
      if (target === 'player') {
        const pl = core.players.find((p) => p.id === tid);
        if (pl) { pl.xp += xp; tname = pl.name; }
      } else {
        const st = core.staff.find((s) => s.id === tid);
        if (st) { st.xp += xp; tname = st.name; }
      }
      const g = { id: Date.now(), target, target_id: tid, tname, xp, rank: body.rank === '' ? null : body.rank, reason: body.reason || '', by_name: me.name, at: new Date().toISOString().slice(0, 19).replace('T', ' ') };
      core.ranks.grants.unshift(g);
      return jsonRes({ ok: true });
    }

    if (path === '/api/eval') {
      const ex = await loadExtra();
      if (u.searchParams.get('only') === 'meta') return jsonRes(ex.evalMeta);
      let rows = ex.evalRows;
      const reg = u.searchParams.get('region');
      const club = u.searchParams.get('club');
      if (reg) {
        const rObj = core.home.regions.find((x) => String(x.id) === reg);
        if (rObj) rows = rows.filter((x) => x.region === rObj.short);
      }
      if (club) {
        const cObj = core.staff.find((x) => String(x.id) === club);
        if (cObj) rows = rows.filter((x) => x.club === cObj.area);
      }
      return jsonRes({ ...ex.evalMeta, rows });
    }

    if (path === '/api/admin/export') {
      return jsonRes({ players: core.players, visits: [], staff: core.staff });
    }

    if (method === 'POST') return jsonRes({ ok: true });
    return jsonRes({ error: 'غير موجود' }, 404);
  }

  window.fetch = function (input, init) {
    const urlStr = typeof input === 'string' ? input : (input && input.url) || '';
    if (urlStr.startsWith('/api/') || urlStr.startsWith(location.origin + '/api/')) {
      return handleApi(urlStr, init).catch((e) => {
        console.error('Static API error:', e);
        return jsonRes({ error: String(e?.message || e) }, 500);
      });
    }
    return realFetch(input, init);
  };
})();
