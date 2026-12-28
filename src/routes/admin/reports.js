// Rapport d'activité en PDF. Ouvert à tout administrateur ; son contenu suit les droits de chacun.
import { auditNow } from '../../audit.js';
import { CONTACT_FIELDS } from '../../constants.js';
import { one } from '../../db.js';
import { renderReport } from '../../report-pdf.js';
import { collect, mayRead, PERIODS, periodOf, SECTIONS, today } from '../../report.js';
import { httpError } from '../../security.js';
import { text } from '../../validation.js';
import { route } from './kit.js';

const PER_HOUR = 30;
const open = (user) => Object.fromEntries(Object.entries(SECTIONS).filter(([, s]) => mayRead(user, s)));
const form = (req, res, values, error = null) => res.page('admin/reports', { title: 'Rapports', PERIODS, available: open(req.user), scripts: ['/js/report.js'], closed: Object.keys(SECTIONS).length - Object.keys(open(req.user)).length, values, error, today: today() });

route('get', '/rapports', 'staff', (req, res) => form(req, res, { periode: 'mois', du: '', au: '', sections: Object.keys(open(req.user)) }));

route('get', '/rapports/pdf', 'staff', async (req, res) => {
  const values = { periode: text(req.query.periode), du: text(req.query.du), au: text(req.query.au), sections: Object.keys(SECTIONS).filter((s) => req.query[`s:${s}`] === '1') };
  if (values.sections.some((s) => !mayRead(req.user, SECTIONS[s]))) throw httpError(403, "Votre rôle ne permet pas d'inclure cette partie dans un rapport.");
  const period = await periodOf(values.periode, values.du, values.au);
  if (!period) return form(req, res.status(422), values, 'Indiquez une date de début et une date de fin, dans l’ordre et sans dépasser aujourd’hui.');
  // Un rapport demande beaucoup de calcul : une limite évite de ralentir le site.
  const { n } = await one("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'report.generate' AND actor_id = ? AND `timestamp` > UTC_TIMESTAMP() - INTERVAL 1 HOUR", [req.user.id]);
  if (n >= PER_HOUR) throw httpError(429, `Vous avez déjà créé ${n} rapports depuis une heure. Réessayez un peu plus tard.`);

  const pdf = await renderReport(await collect(period, values.sections), {
    author: { name: `${req.user.first_name} ${req.user.last_name}`, level: req.user.role === 'super' ? 'Super administrateur' : req.user.role_name ?? 'Administrateur' },
    contact: Object.fromEntries(Object.keys(CONTACT_FIELDS).map((name) => [name, req.saved[name] ?? ''])),
  });
  await auditNow(req, 'report.generate', ['report'], null, { du: period.from, au: period.to, parties: values.sections });
  res.attachment(`rapport-${period.from}-au-${period.to}.pdf`).type('application/pdf').send(pdf);
});
