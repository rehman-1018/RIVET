import type { Example } from './nb';
import { fitTfidf, transform } from './tfidf';
import { trainLinearSvm, trainRbfSvm, scoreLinear, scoreRbf } from './svm';
import type { Trainer } from './evaluate';

/** Trainers for the supervised text classifiers. Features are TF-IDF vectors unless an embedder is supplied (see embedding.ts). */
export const tfidfLinearSvm: Trainer = (tr) => { const v = fitTfidf(tr.map((e) => e.text)); const m = trainLinearSvm(tr.map((e) => transform(v, e.text)), tr.map((e) => e.label)); return (t) => scoreLinear(m, transform(v, t))[0].label; };
export const tfidfRbfSvm: Trainer = (tr) => { const v = fitTfidf(tr.map((e) => e.text)); const m = trainRbfSvm(tr.map((e) => transform(v, e.text)), tr.map((e) => e.label), { C: 10 }); return (t) => scoreRbf(m, transform(v, t))[0].label; };
export type { Example };
