// Entra no Portal do Aluno (TOTVS RM) com o login da pessoa e devolve só a grade curricular.
// Não grava nem registra usuário, senha ou notas: tudo vive só durante esta requisição.

const BASE = 'https://fundacaoeducacional132827.rm.cloudtotvs.com.br/FrameHTML/RM/API/';
const PORTAL = 'https://fundacaoeducacional132827.rm.cloudtotvs.com.br/FrameHTML/web/app/edu/PortalEducacional/';
const ORIGENS = ['https://vinicabral06.github.io', 'http://localhost:8765'];

function cors(req, res) {
  const o = req.headers.origin || '';
  if (ORIGENS.includes(o) || /\.vercel\.app$/.test(new URL(o || 'http://x').hostname)) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
}

// Pote de cookies mínimo: guarda nome=valor de cada Set-Cookie.
function novoPote() {
  const pote = new Map();
  return {
    guardar(resp) {
      const lista = typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
      for (const c of lista) {
        const par = c.split(';')[0];
        const i = par.indexOf('=');
        if (i > 0) pote.set(par.slice(0, i).trim(), par.slice(i + 1).trim());
      }
    },
    header() { return [...pote].map(([k, v]) => `${k}=${v}`).join('; '); }
  };
}

async function chamar(pote, caminho, opcoes = {}) {
  let url = caminho.startsWith('http') ? caminho : BASE + caminho;
  for (let pulo = 0; pulo < 6; pulo++) {
    const resp = await fetch(url, {
      ...opcoes,
      redirect: 'manual',
      headers: {
        'Accept': 'application/json, text/plain, */*',
        'Referer': PORTAL,
        'Origin': 'https://fundacaoeducacional132827.rm.cloudtotvs.com.br',
        'User-Agent': 'Mozilla/5.0 (barema-monitoria)',
        ...(opcoes.body ? { 'Content-Type': 'application/json' } : {}),
        Cookie: pote.header(),
        ...(opcoes.headers || {})
      }
    });
    pote.guardar(resp);
    if (resp.status >= 300 && resp.status < 400 && resp.headers.get('location')) {
      url = new URL(resp.headers.get('location'), url).href;
      opcoes = { method: 'GET' };
      continue;
    }
    return resp;
  }
  throw new Error('redirecionamentos demais');
}

async function json(resp) {
  const t = await resp.text();
  try { return JSON.parse(t); } catch { return null; }
}

export default async function handler(req, res) {
  cors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ erro: 'Use POST.' });

  let corpo = req.body;
  if (typeof corpo === 'string') { try { corpo = JSON.parse(corpo); } catch { corpo = {}; } }
  const user = String(corpo?.user || '').trim();
  const password = String(corpo?.password || '');
  if (!user || !password || user.length > 60 || password.length > 200) {
    return res.status(400).json({ erro: 'Coloque o usuário e a senha do Portal do Aluno.' });
  }

  try {
    const pote = novoPote();

    // 1. Login: devolve uma chave de acesso
    const rLogin = await chamar(pote, 'TOTVSEducacional/Login', {
      method: 'POST',
      body: JSON.stringify({ user, password, alias: 'CorporeRM' })
    });
    const jLogin = await json(rLogin);
    const msgs = jLogin?.messages || jLogin?.$messages || [];
    const chave = jLogin?.value ?? jLogin?.data?.value ?? (typeof jLogin?.data === 'string' ? jLogin.data : null);
    if (!rLogin.ok || !chave || (Array.isArray(msgs) && msgs.length)) {
      return res.status(401).json({ erro: 'Usuário ou senha incorretos no Portal do Aluno.' });
    }

    // 2. Troca a chave pela sessão do portal
    await chamar(pote, 'user/AutoLoginPortal?key=' + encodeURIComponent(chave), { method: 'GET' });

    // 3. Escolhe o contexto do curso de Medicina (o período letivo mais recente)
    const jCtx = await json(await chamar(pote, 'TOTVSEducacional/Contexto', { method: 'GET' }));
    const ctxs = Array.isArray(jCtx?.data) ? jCtx.data : [];
    if (!ctxs.length) return res.status(502).json({ erro: 'Entrei no portal, mas não achei seu curso.' });
    const med = ctxs.filter(c => /medic/i.test(c.NOMECURSO || ''));
    const ctx = (med.length ? med : ctxs).sort((a, b) => (b.IDPERLET || 0) - (a.IDPERLET || 0))[0];
    // o portal não reenvia o contexto cru: monta este objeto (igual ao setContextoWithIdContextoAluno do portal)
    const selecao = {
      CodColigada: ctx.CODCOLIGADA, CodFilial: ctx.CODFILIAL, CodTipoCurso: ctx.CODTIPOCURSO,
      IdContextoAluno: ctx.IDCONTEXTOALUNO, IdHabilitacaoFilial: ctx.IDHABILITACAOFILIAL,
      IdPerlet: ctx.IDPERLET, RA: ctx.RA,
      AcessoDadosAcademicos: ctx.ACESSODADOSACADEMICOS == 'S',
      AcessoDadosFinanceiros: ctx.ACESSODADOSFINANCEIROS == 'S'
    };
    await chamar(pote, 'TOTVSEducacional/Contexto/Selecao', { method: 'POST', body: JSON.stringify(selecao), headers: { 'Content-Type': 'application/json;charset=utf-8' } });

    // 4. Grade curricular com todos os períodos
    const jGrade = await json(await chamar(pote, 'TOTVSEducacional/GradeCurricular/EnsinoSuperior', { method: 'GET' }));
    const linhas = jGrade?.data?.APRESENTACAOHISTORICO;
    if (!Array.isArray(linhas)) return res.status(502).json({ erro: 'Entrei no portal, mas a grade curricular não veio.' });

    // Só o necessário: nome da disciplina, período, nota e situação
    const lista = linhas.map(x => ({ d: x.DISCIPLINA, p: x.CODPERIODO, n: x.NOTA, s: x.STATUS, e: x.STATUSENUM, t: x.TIPOENUM, i: x.IDTURMADISC }));

    // 5. Notas do período em curso (a grade só mostra a nota quando a disciplina é fechada)
    let atual = [];
    try {
      const jNF = await json(await chamar(pote, 'TOTVSEducacional/v1/NotaFaltaUnificada', { method: 'GET' }));
      const nf = jNF?.data?.NotaFaltaUnificada;
      if (Array.isArray(nf)) atual = nf.map(x => {
        const ks = Object.keys(x);
        const kf = ks.find(k => /^Nota Final/i.test(k)), kp = ks.find(k => /^Nota Parcial/i.test(k));
        return { i: x.IDTURMADISC, nf: kf ? x[kf] : null, np: kp ? x[kp] : null };
      });
    } catch {}

    // Sai da sessão no portal
    chamar(pote, 'TOTVSEducacional/Logout', { method: 'POST', body: '{}' }).catch(() => {});

    return res.status(200).json({ lista, atual });
  } catch (e) {
    return res.status(502).json({ erro: 'O Portal do Aluno não respondeu. Tente de novo em instantes.' });
  }
}
