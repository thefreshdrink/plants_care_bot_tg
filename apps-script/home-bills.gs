/**
 * счета за квартиру: gmail -> google drive -> бот home.
 *
 * раз в 15 минут берёт письма с ярлыком home_bills, которые ещё не обработаны, и для каждого:
 *   1. сохраняет pdf счёта в архив на drive (housing/<год>/ГГ/ММ/ДД_<тип>.pdf), без дублей;
 *   2. отправляет письмо в бота (home?ingest);
 *   3. после ответа 200 ставит ярлык home_bills/processed.
 * если drive или бот не ответили, письмо не помечается, и через 15 минут будет новая попытка.
 *
 * script properties (настройки проекта -> свойства скрипта):
 *   HOME_INGEST_URL       https://gjnajqsbpqfeidtqazqs.supabase.co/functions/v1/home?ingest=1
 *   HOME_INGEST_SECRET    тот же, что в supabase
 *   HOUSING_FOLDER_ID     106n8GnunNxPYrdMw-xLePcXChQ_KNsIW
 *   SENDER_TYPES          {"eac.com.cy":"electricity_bill","cablenetcy.net":"cablenet_wifi","eoalemesos.org.cy":"water_bill"}
 *   HOME_ALLOWED_SENDERS  eac.com.cy,cablenetcy.net,no-reply-waterbill@eoalemesos.org.cy,<твой адрес>
 *   MANUAL_TO             (необязательно) адрес для сканов, например <имя>+bills@gmail.com.
 *                         письма на него скрипт берет без ярлыка. в теме пиши, что это: EAC, вода, мусор, cablenet
 */

var QUERY = 'label:home_bills -label:home_bills/processed newer_than:30d';

// запрос с учетом адреса для сканов: письма на него берем и без ярлыка
function query_() {
  var manual = (PropertiesService.getScriptProperties().getProperty('MANUAL_TO') || '').trim();
  return manual
    ? '{label:home_bills to:' + manual + '} -label:home_bills/processed newer_than:30d'
    : QUERY;
}
var DONE_LABEL = 'home_bills/processed';
var TZ = 'Asia/Nicosia';

function props_() {
  var p = PropertiesService.getScriptProperties();
  var need = ['HOME_INGEST_URL', 'HOME_INGEST_SECRET', 'HOUSING_FOLDER_ID', 'SENDER_TYPES', 'HOME_ALLOWED_SENDERS'];
  var out = {};
  need.forEach(function (k) {
    var v = p.getProperty(k);
    if (!v) throw new Error('нет свойства скрипта ' + k);
    out[k] = v.trim();
  });
  out.types = JSON.parse(out.SENDER_TYPES);
  out.allowed = out.HOME_ALLOWED_SENDERS.split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(String);
  return out;
}

// «EAC <noreply@eac.com.cy>» -> noreply@eac.com.cy
function address_(from) {
  var m = from.match(/<([^>]+)>/);
  return (m ? m[1] : from).trim().toLowerCase();
}

// элемент с @ сравниваем с адресом целиком, без @ — с доменом. так же проверяет и бот
function matches_(addr, item) {
  var domain = addr.split('@')[1] || '';
  return item.indexOf('@') >= 0 ? addr === item : (domain === item || domain.slice(-(item.length + 1)) === '.' + item);
}

function isAllowed_(addr, cfg) {
  return cfg.allowed.some(function (item) { return matches_(addr, item); });
}

// тип файла по отправителю: сначала полный адрес, потом домен
function typeOf_(addr, cfg) {
  var keys = Object.keys(cfg.types).sort(function (a, b) { return b.length - a.length; });
  for (var i = 0; i < keys.length; i++) {
    if (matches_(addr, keys[i].toLowerCase())) return cfg.types[keys[i]];
  }
  return 'bill';
}

// тип для скана, который пришел от тебя самой: по слову в теме
function typeFromSubject_(subject) {
  var s = subject.toLowerCase();
  if (/\beac\b|электр|свет/.test(s)) return 'electricity_bill';
  if (/\beoa\b|вод[аы]|water/.test(s)) return 'water_bill';
  if (/cablenet|wi-?fi|интернет/.test(s)) return 'cablenet_wifi';
  if (/мусор|refuse/.test(s)) return 'refuse_tax_bill';
  return 'bill';
}

function fileType_(msg, addr, cfg) {
  var t = typeOf_(addr, cfg);
  return t === 'bill' ? typeFromSubject_(msg.getSubject()) : t;
}

// сам счёт среди вложений. у EAC их три pdf: «045 495 1248.pdf» (счёт), «Bill Back Page.pdf»
// (оборот с условиями) и рекламная брошюра, и тип у всех application/octet-stream. поэтому:
//   1. берём всё, что называется *.pdf, и выкидываем оборот и условия;
//   2. если цифры из имени файла есть в теме письма (номер аккаунта), это счёт;
//   3. иначе файл с bill/invoice/statement/λογαριασμός в имени;
//   4. иначе самый крупный.
function pickPdf_(msg) {
  var pdfs = msg.getAttachments({ includeInlineImages: false }).filter(function (a) {
    return (a.getContentType() === 'application/pdf' || /\.pdf$/i.test(a.getName())) &&
      !/back\s*page|terms|conditions|όροι/i.test(a.getName());
  });
  if (!pdfs.length) return null;
  var subjectDigits = msg.getSubject().replace(/\D/g, '');
  var byNumber = pdfs.filter(function (a) {
    var d = a.getName().replace(/\D/g, '');
    return d.length >= 6 && subjectDigits.indexOf(d) >= 0;
  });
  if (byNumber.length) return byNumber[0];
  var named = pdfs.filter(function (a) { return /bill|invoice|statement|λογαριασμ/i.test(a.getName()); });
  var pool = named.length ? named : pdfs;
  pool.sort(function (a, b) { return b.getSize() - a.getSize(); });
  return pool[0];
}

function yearFolder_(root, year) {
  var it = root.getFoldersByName(year);
  return it.hasNext() ? it.next() : root.createFolder(year);
}

// сохраняет pdf в архив. если файл с таким именем уже есть, берёт его
function saveToDrive_(pdf, date, type, cfg) {
  var root = DriveApp.getFolderById(cfg.HOUSING_FOLDER_ID);
  var folder = yearFolder_(root, Utilities.formatDate(date, TZ, 'yyyy'));
  var name = Utilities.formatDate(date, TZ, 'yy/MM/dd') + '_' + type + '.pdf';
  var existing = folder.getFilesByName(name);
  var file = existing.hasNext() ? existing.next() : folder.createFile(pdf.copyBlob().setName(name));
  return { id: file.getId(), url: file.getUrl(), name: name };
}

// бот ответил датой счета (bill_date: YYYY-MM-DD). файл получает имя ГГ/ММ/ДД_<тип>.pdf и папку года по ней
function renameByBillDate_(drive, body, cfg) {
  var d;
  try { d = JSON.parse(body).bill_date; } catch (e) { return; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) return;
  var file = DriveApp.getFileById(drive.id);
  var type = drive.name.replace(/^\d\d\/\d\d\/\d\d_/, '');
  var name = d.slice(2, 4) + '/' + d.slice(5, 7) + '/' + d.slice(8, 10) + '_' + type;
  if (file.getName() === name) return;
  var root = DriveApp.getFolderById(cfg.HOUSING_FOLDER_ID);
  file.setName(name);
  file.moveTo(yearFolder_(root, d.slice(0, 4)));
  console.log('  файл на drive: ' + name);
}

function send_(msg, pdf, drive, cfg) {
  var payload = {
    gmail_message_id: msg.getId(),
    from: msg.getFrom(),
    subject: msg.getSubject(),
    date: msg.getDate().toISOString(),
    text: msg.getPlainBody().slice(0, 50000),
    pdf_base64: pdf ? Utilities.base64Encode(pdf.getBytes()) : null,
    pdf_name: pdf ? pdf.getName() : null,
    drive_file_id: drive ? drive.id : null,
    drive_url: drive ? drive.url : null,
  };
  var res = UrlFetchApp.fetch(cfg.HOME_INGEST_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-ingest-secret': cfg.HOME_INGEST_SECRET },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  return { code: res.getResponseCode(), body: res.getContentText().slice(0, 500) };
}

function pushBills() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // прошлый запуск ещё идёт
  try {
    var cfg = props_();
    var done = GmailApp.getUserLabelByName(DONE_LABEL) || GmailApp.createLabel(DONE_LABEL);
    var threads = GmailApp.search(query_(), 0, 20);
    threads.forEach(function (thread) {
      var ok = true;
      thread.getMessages().forEach(function (msg) {
        try {
          var addr = address_(msg.getFrom());
          if (!isAllowed_(addr, cfg)) {
            // не счёт (например, «заявка принята» от водоканала): в архив не кладём, в бота не шлём
            console.log('пропускаю, отправитель не в списке: ' + addr + ' / ' + msg.getSubject());
            return;
          }
          var pdf = pickPdf_(msg);
          var drive = pdf ? saveToDrive_(pdf, msg.getDate(), fileType_(msg, addr, cfg), cfg) : null;
          var r = send_(msg, pdf, drive, cfg);
          console.log(msg.getSubject() + ' -> ' + r.code + ' ' + r.body);
          // свой скан: бот прочитал дату самого счета, переименовываем файл на drive под нее
          if (r.code === 200 && drive && typeOf_(addr, cfg) === 'bill') renameByBillDate_(drive, r.body, cfg);
          if (r.code !== 200) ok = false;
        } catch (e) {
          console.error(msg.getSubject() + ': ' + e);
          ok = false;
        }
      });
      if (ok) thread.addLabel(done);
    });
  } finally {
    lock.releaseLock();
  }
}

// проверка без отправки: что скрипт сделал бы с каждым письмом. ничего не сохраняет и не помечает
function dryRun() {
  var cfg = props_();
  DriveApp.getFolderById(cfg.HOUSING_FOLDER_ID); // упадёт, если нет доступа к папке
  GmailApp.search(query_(), 0, 20).forEach(function (thread) {
    thread.getMessages().forEach(function (msg) {
      var addr = address_(msg.getFrom());
      var pdf = pickPdf_(msg);
      var name = Utilities.formatDate(msg.getDate(), TZ, 'yyyy') + '/' +
        Utilities.formatDate(msg.getDate(), TZ, 'yy/MM/dd') + '_' + fileType_(msg, addr, cfg) + '.pdf';
      console.log([
        msg.getSubject(),
        'от ' + addr + (isAllowed_(addr, cfg) ? '' : ' (не в списке, пропущу)'),
        pdf ? 'pdf: ' + pdf.getName() + ' -> ' + name : 'pdf нет, отправлю только текст',
      ].join('\n  '));
    });
  });
}

// один раз: триггер раз в 15 минут (старые триггеры pushBills удаляются, чтобы не было двух)
function install() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'pushBills') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('pushBills').timeBased().everyMinutes(15).create();
  console.log('готово: pushBills будет запускаться раз в 15 минут');
}

// ---------- разовый импорт истории из архива на drive
//
// проходит по всем pdf в housing/<год>/ с именами вида ГГ/ММ/ДД_<тип>.pdf и отправляет их в бота
// с пометкой «история»: бот сохраняет их закрытыми, в группу ничего не пишет.
// за один запуск успевает около 30 файлов (у google лимит 6 минут). запускай importHistory,
// пока в журнале не появится «готово». уже отправленные файлы второй раз не уходят.

var NAME_RE = /^(\d\d)\/(\d\d)\/(\d\d)_(.+)\.pdf$/i;

function archiveFiles_(cfg) {
  var root = DriveApp.getFolderById(cfg.HOUSING_FOLDER_ID);
  var out = [];
  var years = root.getFolders();
  while (years.hasNext()) {
    var y = years.next();
    if (!/^\d{4}$/.test(y.getName())) continue;
    var files = y.getFiles();
    while (files.hasNext()) {
      var f = files.next();
      var m = f.getName().match(NAME_RE);
      if (m) out.push({ file: f, date: '20' + m[1] + '-' + m[2] + '-' + m[3], type: m[4].toLowerCase() });
    }
  }
  out.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  return out;
}

function importHistory() {
  var started = Date.now();
  var cfg = props_();
  var p = PropertiesService.getScriptProperties();
  var done = JSON.parse(p.getProperty('IMPORT_DONE') || '[]');
  var all = archiveFiles_(cfg);
  var todo = all.filter(function (x) { return done.indexOf(x.file.getId()) < 0; });
  console.log('в архиве ' + all.length + ' файлов, осталось ' + todo.length);
  var created = 0;
  for (var i = 0; i < todo.length; i++) {
    if (Date.now() - started > 5 * 60 * 1000) {
      console.log('время вышло: отправлено ' + created + ', осталось ' + (todo.length - i) + '. запусти importHistory еще раз');
      return;
    }
    var x = todo[i];
    var res = UrlFetchApp.fetch(cfg.HOME_INGEST_URL, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-ingest-secret': cfg.HOME_INGEST_SECRET },
      payload: JSON.stringify({
        history: true,
        type: x.type,
        bill_date: x.date,
        drive_file_id: x.file.getId(),
        drive_url: x.file.getUrl(),
        pdf_base64: Utilities.base64Encode(x.file.getBlob().getBytes()),
      }),
      muteHttpExceptions: true,
    });
    var code = res.getResponseCode();
    console.log(x.date + ' ' + x.type + ' -> ' + code + ' ' + res.getContentText().slice(0, 200));
    if (code === 200) {
      done.push(x.file.getId());
      p.setProperty('IMPORT_DONE', JSON.stringify(done));
      created++;
    }
  }
  console.log('готово: отправлено ' + created + '. если были ошибки (не 200), запусти importHistory еще раз, они повторятся');
}
