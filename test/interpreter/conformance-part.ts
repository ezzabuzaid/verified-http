import { proveApp } from '../../src/interpreter/prove-app.ts';
import type { InterpreterLabels } from './conformance.ts';

// Proves one app with the interpreter in a process of its own, and sends the labels to the program that asked. So no other app has an influence on the questions to the solver.
const [, , file = ''] = process.argv;

async function label(): Promise<InterpreterLabels> {
  const proof = await proveApp(file);
  if (proof.kind === 'unknown app') return { kind: 'unknown app', reason: proof.reason };
  const labels = proof.reports.flatMap(({ route, verdicts }) => [...verdicts].map(([invariant, { label: own }]) => [`${route.method} ${route.path} / ${invariant}`, own] as const));
  return { kind: 'proved app', labels };
}

process.send?.(await label());
