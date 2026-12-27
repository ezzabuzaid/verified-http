import ts from 'typescript';

/**
 * The body of a handler with each result in a list of one: `return x;` becomes `return [(x)];`.
 * A handler gives its result through a promise, and a promise reads `.then` of the value that it carries.
 * The checker can refuse that read. Without the list the refusal of the judge's own read would hide what the snippet does.
 */
export function boxResults(body: string): string {
  const opening = 'async function handler() {\n';
  const file = ts.createSourceFile('handler.ts', `${opening}${body}\n}`, ts.ScriptTarget.ESNext, true);
  const results: ts.Expression[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isReturnStatement(node) && node.expression) results.push(node.expression);
    ts.forEachChild(node, (child) => {
      // A function inside the handler keeps its own results.
      if (!ts.isFunctionLike(child)) collect(child);
    });
  };
  for (const handler of file.statements) ts.forEachChild(handler, collect);
  return results.reduceRight((code, result) => {
    const [start, end] = [result.getStart() - opening.length, result.end - opening.length];
    return `${code.slice(0, start)}[(${code.slice(start, end)})]${code.slice(end)}`;
  }, body);
}
