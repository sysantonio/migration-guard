import { check } from './src/check.mjs';
import { comparePlans } from './compare.mjs';

const el = id => document.getElementById(id);
const set = (id, value) => { el(id).textContent = value; };
const make = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
const sides = ['before', 'after'];
const spanish = new Map(Array.from(document.querySelectorAll('[data-en]'), n => [n, n.textContent]));
let en = false, sample = '', current = null, epoch = 0;
const t = (es, english) => en ? english : es;
const fmt = n => n == null ? '—' : n.toLocaleString(t('es-ES', 'en-US'), {maximumFractionDigits: 3});
const signed = n => (n > 0 ? '+' : '') + fmt(n);

async function asset(path, type) {
  const response = await fetch(path, {referrerPolicy:'no-referrer'});
  if (!response.ok) throw Error('Asset unavailable');
  return response[type]();
}
// Load static resources just once, before accepting user data.
const resources = Promise.all([
  asset('sql_time_machine.wasm','arrayBuffer'),
  asset('before.json','text'), asset('after.json','text')
]).catch(() => null);

function controls() {
  const mysql = el('dialect').value === 'mysql';
  el('planInputs').hidden = el('planOptions').hidden = mysql;
  el('mysqlHint').hidden = !mysql;
  set('kind', sample ? t('Ejemplo', 'Example') : t('Tus datos', 'Your files'));
  for (const key of ['slow','fast','mysql']) el(key).setAttribute('aria-pressed', key === sample);
  for (const side of sides) {
    const total = el(side).files.length;
    set(side + 'Count', sample && !mysql ? t('1 ejemplo','1 sample') :
      total ? total + t(' elegidos',' selected') : t('+ Añadir JSON','+ Add JSON'));
  }
}

function invalidate(message = t('Pulsa «Revisar cambio» para analizar los datos actuales.', 'Select “Review change” to analyze the current inputs.')) {
  epoch++;
  current = null;
  el('download').disabled = el('print').disabled = true;
  el('report').hidden = true;
  el('notice').hidden = false;
  set('notice', message);
  controls();
}

function clearPlans() {
  for (const side of sides) el(side).value = '';
}

function useExample(key) {
  el('form').reset();
  sample = key;
  el('dialect').value = key === 'mysql' ? 'mysql' : 'postgres';
  el('sql').value = ({
    slow: 'DROP INDEX CONCURRENTLY\n  orders_customer_created_idx;',
    fast: 'ALTER TABLE orders\n  ADD COLUMN delivery_note text;',
    mysql: 'START TRANSACTION;\nALTER TABLE orders\n  ADD COLUMN note text, ALGORITHM=COPY;\nCOMMIT;'
  })[key] ?? '';
  invalidate(t('Pega una migración o añade dos grupos de planes PostgreSQL.', 'Paste a migration or add two sets of PostgreSQL plans.'));
  if (key) run();
}

for (const key of ['slow','fast','mysql']) el(key).onclick = () => useExample(key);
el('clearForm').onclick = () => useExample('');
el('noPlans').onclick = () => {
  clearPlans();
  if (sample) el('sql').value = '';
  sample = '';
  invalidate();
};
el('form').oninput = event => {
  const id = event.target.id;
  if (id === 'uploadSql' || sides.includes(id)) return;
  if (id === 'sql' || id === 'dialect') {
    if (sample && id === 'dialect') el('sql').value = '';
    if (sample || id === 'dialect') clearPlans();
    sample = '';
    el('uploadSql').value = '';
  }
  invalidate();
};
for (const side of sides) el(side).onchange = () => {
  if (sample) el('sql').value = '';
  sample = '';
  invalidate();
};
el('uploadSql').onchange = async () => {
  const file = el('uploadSql').files[0];
  if (!file) return;
  sample = '';
  el('sql').value = '';
  el('uploadSql').value = '';
  invalidate(t('Leyendo SQL…','Reading SQL…'));
  const ticket = epoch;
  try {
    if (file.size > 262144 || !file.size) throw Error();
    const sql = await utf8(file);
    if (epoch !== ticket) return;
    el('sql').value = sql;
    invalidate();
  } catch {
    if (epoch === ticket) invalidate(t('Elige un SQL UTF-8 de 1 byte a 256 KiB.','Choose a UTF-8 SQL file from 1 byte to 256 KiB.'));
  }
};

async function utf8(file) {
  return new TextDecoder('utf-8', {fatal:true}).decode(await file.arrayBuffer());
}

function budget() {
  function num(id) {
    const field = el(id);
    if (!field.validity.valid) {
      el('limits').open = true;
      field.reportValidity();
      throw Error(t('Revisa los valores de los umbrales.', 'Check the threshold values.'));
    }
    return field.value === '' ? null : field.valueAsNumber;
  }
  return { max_percent:num('relative'), min_ms:num('absolute'), minimum:num('min'),
    reads:num('reads'), writes:num('writes'), scan:el('scan').checked };
}

async function plans() {
  if (el('dialect').value === 'mysql') return null;
  const [a,b] = sides.map(side => Array.from(el(side).files));
  if (!sample && !a.length && !b.length) return null;
  if (!sample && (!a.length || !b.length || a.length > 30 || b.length > 30 ||
      [...a,...b].reduce((sum,f) => sum + f.size, 0) > 3 * 1024 * 1024)) {
    throw Error(t('Selecciona entre 1 y 30 planes por lado, hasta 3 MiB en total.',
      'Choose 1–30 plans per side, up to 3 MiB total.'));
  }
  const request = budget();
  const loaded = await resources;
  if (!loaded) throw Error(t('Falta el motor local. Vuelve a cargar la página.', 'Local engine unavailable. Reload this page.'));
  const [wasm, before, after] = loaded;
  try {
    request.before = sample ? [before] : await Promise.all(a.map(utf8));
    request.after = sample ? [sample === 'fast' ? before : after] : await Promise.all(b.map(utf8));
    const result = await comparePlans(wasm, request);
    if (!result.redacted || result.schema_version !== 1) throw Error();
    return result;
  } catch (error) {
    const match = /^(before|after) sample (\d+)/.exec(error.message);
    const prefix = match ? (match[1] === 'before' ? t('Antes', 'Before') : t('Después', 'After')) + ' #' + match[2] + ' · ' : '';
    throw Error(prefix + t('Revisa el JSON de EXPLAIN ANALYZE y el tamaño de los archivos.',
      'Check the EXPLAIN ANALYZE JSON and file sizes.'));
  }
}

async function run() {
  invalidate(t('Analizando en esta pestaña…','Reviewing in this tab…'));
  const ticket = epoch;
  try {
    const sql = el('sql').value;
    if (new TextEncoder().encode(sql).length > 262144)
      throw Error(t('El SQL supera los 256 KiB.', 'SQL exceeds 256 KiB.'));
    const dialect = el('dialect').value, wrapped = el('wrapped').checked;
    const strict = el('strict').checked;
    const { statements, findings } = check(sql, dialect, wrapped);
    if (sql.trim() && !statements) throw Error(t('No se detectaron sentencias SQL.', 'No SQL statements detected.'));
    const comparison = await plans();
    if (epoch !== ticket) return;
    if (!statements && !comparison) throw Error(t('Añade SQL o dos grupos de planes.', 'Add SQL or two sets of plans.'));
    const failed = comparison?.failed || findings.some(f => strict || f.level === 'error');
    const verdict = failed ? 'BLOCK' : findings.length ? 'REVIEW' : 'PASS';
    current = { schemaVersion:1, version:'0.5.0', example:sample || null, verdict, dialect,
      migration:statements ? { statements, wrapped, strict, findings } : null, comparison };
    render();
  } catch (error) {
    if (ticket === epoch) invalidate(error.message);
  }
}

const advice = {
  DDL001:'Confirma qué datos desaparecerán y ensaya su recuperación.',
  DDL002:'Quitar un índice o una restricción puede cambiar los planes o la integridad de los datos. Comprueba qué consultas dependen de ellos.',
  DDL003:'Coordina el cambio de nombre con los lectores antiguos y limita la espera del bloqueo.',
  DDL004:'Comprueba los nulos y rellena las filas existentes antes de exigir un valor.',
  DML001:'La escritura carece de WHERE en su bloque. Revisa las filas afectadas y divide el trabajo en lotes.',
  SQL002:'Clasifica y revisa manualmente la sentencia no reconocida.',
  PG008:'Ensaya el bloqueo y la duración de la operación de mantenimiento.',
  SQL001:'Revisa manualmente la operación y las rutinas que invoca.',
  PG001:'La creación del índice puede bloquear escrituras. Evalúa CONCURRENTLY fuera de una transacción.',
  PG002:'Ejecuta esta operación de índice fuera de una transacción.',
  PG003:'Ensaya la conversión de tipo y mide cuánto dura el bloqueo.',
  PG004:'Valida los datos antes de aplicar SET NOT NULL.',
  PG005:'Evalúa usar NOT VALID y validar las filas en otro paso.',
  PG006:'La restricción puede crear un índice bajo bloqueo. Revisa si puedes aprovechar uno existente.',
  PG007:'El valor por fila puede reescribir la tabla. Prepara la columna y rellénala por lotes.',
  MY001:'ALGORITHM=COPY reconstruye la tabla y bloquea escrituras. Reserva una ventana de mantenimiento.',
  MY002:'El bloqueo limita las escrituras simultáneas. Revisa la ventana de despliegue.',
  MY003:'MySQL podría copiar la tabla. Ensaya un algoritmo explícito compatible.',
  MY004:'El DDL puede confirmar la transacción en curso. Separa los cambios de esquema y de datos.',
  MY005:'El cambio de partición puede mover filas o reconstruir almacenamiento. Revisa bloqueos y ubicación.'
};

function drawMetrics(c) {
  const { before:a, after:b, budget:limits } = c;
  set('sampleCount', a.samples + ' → ' + b.samples + t(' MEDICIONES',' RUNS'));
  set('median', fmt(b.median_ms) + ' ms');
  set('delta', signed(c.delta_ms) + ' ms' + (c.delta_percent == null ? '' : '  ·  ' + signed(c.delta_percent) + '%'));
  el('delta').className = c.timing_failed ? 'exceeded' : '';
  for (const [id, side] of [['Before',a],['After',b]]) {
    el('bar'+id).max = Math.max(a.median_ms, b.median_ms, 0.001);
    el('bar'+id).value = side.median_ms;
    el('bar'+id).setAttribute('aria-label', id === 'Before' ? t('Antes', 'Before') : t('Después','After'));
    set('ms'+id, fmt(side.median_ms) + ' ms');
  }
  el('metrics').replaceChildren();
  for (const [key,label] of [
    ['median_shared_read',t('Bloques leídos','Shared blocks read')],
    ['median_temp_written',t('Escrituras temporales','Temp blocks written')],
    ['mad_ms',t('Desviación mediana (ms)','Median abs. deviation (ms)')]
  ]) {
    const row = document.createElement('tr');
    row.append(make('td',label), make('td',fmt(a[key])), make('td',fmt(b[key])));
    el('metrics').append(row);
  }
  const messages = {
    timing:t('Supera ambos límites de tiempo','Exceeds both timing limits') + ' ('+fmt(limits.max_percent)+'% / '+fmt(limits.min_ms)+' ms).',
    shared_read_increase: t('Lecturas de más','Extra reads') + ' · ' + signed(c.delta_read_blocks) + ' > ' + fmt(limits.max_read_blocks_increase),
    temp_written_increase: t('Escrituras temporales de más','Extra temporary writes') + ' · ' + signed(c.delta_temp_blocks) + ' > ' + fmt(limits.max_temp_blocks_increase),
    shared_read_missing:t('Faltan lecturas compartidas. Captura BUFFERS en cada ejecución.', 'Missing shared reads. Capture BUFFERS on every run.'),
    temp_written_missing:t('Faltan escrituras temporales. Captura BUFFERS en cada ejecución.', 'Missing temporary writes. Capture BUFFERS on every run.'),
    insufficient_samples:t('Faltan mediciones. Mínimo por lado', 'Insufficient samples. Minimum per side') + ' · '+limits.min_samples,
    scan_change:t('La consulta pasa de usar índice a una lectura secuencial.', 'The query switches from indexed to sequential access.')
  };
  el('why').replaceChildren(...c.reasons.map(r => make('li', messages[r] ?? r)));
  const tips = [];
  if (c.scan_changes.length && !limits.fail_on_scan) tips.push(messages.scan_change);
  if (Math.min(a.samples,b.samples) < 3) tips.push(t('Muestra pequeña. Repite la medición con una carga comparable.', 'Small sample. Repeat under comparable load.'));
  if (sample === 'fast') tips.push(t('Este ejemplo reutiliza el mismo plan en ambos lados.', 'This example reuses the same plan on both sides.'));
  set('evidence', tips.join(' '));
  drawTrees(a.plan,b.plan);
}

// Visualize representative plan topology using safe engine-projected labels.
function drawTrees(before,after) {
  const holder=el('planTrees');
  holder.replaceChildren();
  for(const [side,plan] of [[t('Antes','Before'),before],[t('Después','After'),after]]) {
    const section=document.createElement('section');
    section.className='treeSide';
    section.append(make('h3',side));
    const nodes=Array.isArray(plan?.tree)?plan.tree:[];
    if(!nodes.length) {
      section.append(make('p',t('Sin árbol disponible.','No tree available.')));
    } else {
      const root=document.createElement('ul');
      root.className='planTree';
      const parents=new Map();
      for(const node of nodes.slice(0,128)) {
        const li=document.createElement('li');
        const card=document.createElement('div');card.className='treeNode';
        card.append(make('strong',node.kind));
        if(node.loops===0)card.append(make('small',t('No ejecutado','Not executed')));
        else card.append(make('small',t('Filas estimadas / reales','Estimated / actual rows')+' '+fmt(node.estimated_rows)+' / '+fmt(node.actual_rows)));
        if(node.kind==='Seq Scan'||node.kind==='Parallel Seq Scan')card.classList.add('sequential');
        li.append(card);
        const child=document.createElement('ul');li.append(child);
        (parents.get(node.parent)??root).append(li);parents.set(node.id,child);
      }
      section.append(root);
      if(plan.tree_truncated)section.append(make('p',t('Visualización limitada a 128 nodos; análisis completo.','Display limited to 128 nodes; full analysis retained.')));
    }
    holder.append(section);
  }
}

function selectLine(line) {
  const field = el('sql'), rows = field.value.split('\n');
  const start = rows.slice(0,line-1).reduce((n,s) => n + s.length + 1, 0);
  field.focus();
  field.setSelectionRange(start, start + rows[line-1].length);
}

function render() {
  const {verdict, migration:m, comparison:c, dialect} = current;
  el('decision').dataset.verdict = verdict;
  set('source', (sample ? t('EJEMPLO','SAMPLE') : 'LOCAL') + ' / ' + (dialect === 'mysql' ? 'MYSQL' : 'POSTGRESQL'));
  set('status', {BLOCK:t('Bloquear','Block'),REVIEW:t('Revisar','Review'),PASS:t('Dentro de límites','Within limits')}[verdict]);
  const headlines = {
    BLOCK:c?.timing_failed ? t('La consulta se ralentiza','The query slows down') : t('Hay criterios sin cumplir','Review criteria unmet'),
    REVIEW:t('Revisa los avisos SQL','Review the SQL warnings'),
    PASS:t('Se cumplen los criterios evaluados','Evaluated checks passed')
  };
  set('headline', headlines[verdict]);
  set('explain', [
    m ? m.statements + (m.statements === 1 ? t(' sentencia SQL',' SQL statement') : t(' sentencias SQL',' SQL statements')) + ' · ' + m.findings.length + (m.findings.length === 1 ? t(' hallazgo',' finding') : t(' hallazgos',' findings')) : t('Sin migración','No migration'),
    c ? c.reasons.length + (c.reasons.length === 1 ? t(' criterio de rendimiento incumplido',' failed performance check') : t(' criterios de rendimiento incumplidos',' failed performance checks')) : t('Sin comparación de planes','No plan comparison')
  ].join('  /  '));
  el('planResult').hidden = !c;
  if (c) drawMetrics(c);
  el('sqlResult').hidden = !m;
  if (m) {
    const list = el('findings');
    list.replaceChildren();
    set('count', m.findings.length + t(' EN TOTAL',' TOTAL'));
    if (!m.findings.length) list.append(make('p',t('Sin hallazgos en las reglas aplicadas.','No findings under the selected rules.')));
    for (const f of m.findings.slice(0,50)) {
      const item = document.createElement('article');
      const button = make('button', f.rule + ' · ' + t('Línea ','Line ') + f.line);
      button.onclick = () => selectLine(f.line);
      const blocking = m.strict || f.level === 'error';
      const level = make('small', blocking ? t('Bloqueante','Blocking') : t('Aviso','Warning'));
      item.append(button,level, make('p', en ? f.message : (advice[f.rule] ?? f.message)));
      list.append(item);
    }
    if (m.findings.length > 50) list.append(make('p',t('Se muestran 50. El JSON incluye todos los hallazgos.','Showing 50. Export JSON for every finding.')));
  }
  el('notice').hidden = true;
  el('report').hidden = false;
  el('download').disabled = el('print').disabled = false;
}

el('language').onclick = () => {
  en = !en;
  document.documentElement.lang = en ? 'en' : 'es';
  set('language', en ? 'ES' : 'EN');
  for (const [node, es] of spanish) node.textContent = t(es, node.dataset.en);
  controls();
  if (current) render();
  else invalidate();
};
el('download').onclick = () => {
  if (!current) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(current,null,2)+'\n'], {type:'application/json'}));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'sql-review-' + current.verdict.toLowerCase() + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};
el('print').onclick = () => { if (current) window.print(); };
el('form').onsubmit = async event => {
  event.preventDefault();
  await run();
  if (matchMedia('(max-width: 800px)').matches) el('output').scrollIntoView({block:'start'});
};
useExample('slow');
