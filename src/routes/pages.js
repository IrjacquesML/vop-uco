import { Router } from 'express';
import { all, one } from '../db.js';
import { courseFor } from '../lessons.js';
import { render, sections } from '../markup.js';
import { livePage } from '../pages.js';

export const pages = Router();
const seo = (p) => ({ title: p.seo_title || p.title, description: p.seo_description, noindex: p.noindex });

pages.get('/', async (req, res) => {
  const [content, lessons] = await Promise.all([livePage('accueil'), courseFor(req.user, req.settings)]);
  // Sans titre de recherche choisi, l'onglet garde le nom du site.
  res.page('home', { ...seo(content), title: content.seo_title, content, parts: sections(content.body), lessons, scripts: ['/js/home.js'] });
});
pages.get('/accueil', (req, res) => res.redirect(301, '/'));

pages.get('/lecons', async (req, res) => {
  const lessons = await courseFor(req.user, req.settings);
  res.page('lessons', { title: 'Les leçons', lessons, scripts: ['/js/filter.js'] });
});

// Présentation publique ; un élève connecté passe à la page d'étude (learner.js).
pages.get('/lecons/:slug', async (req, res, next) => {
  if (req.user) return next();
  const lessons = await courseFor(null, req.settings);
  const lesson = lessons.find((l) => l.slug === req.params.slug);
  if (!lesson) return next();
  const questions = lesson.blocker ? [] : await all('SELECT text FROM questions WHERE lesson_id = ? AND deleted_at IS NULL ORDER BY position', [lesson.id]);
  res.page('lesson-intro', { title: lesson.title, lesson, questions, first: lessons.find((l) => !l.closed) ?? lessons[0] });
});

/** Pages rédigées dans l'administration ; montées en dernier, elles ne masquent aucune adresse du site. */
export const customPages = Router();
customPages.get('/:slug', async (req, res, next) => {
  const content = await livePage(req.params.slug);
  if (content) return res.page('page', { ...seo(content), content, html: render(content.body) });
  const moved = await one(`SELECT p.slug FROM page_redirects r JOIN pages p ON p.id = r.page_id WHERE r.slug = ? AND p.live_version_id IS NOT NULL`, [req.params.slug]);
  if (moved) return res.redirect(301, `/${moved.slug}`);
  next();
});
