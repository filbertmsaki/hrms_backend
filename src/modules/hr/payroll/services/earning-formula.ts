import { BadRequestException } from '@nestjs/common';
import Decimal from 'decimal.js';

type Formula = (resolve: (code: string) => Decimal) => Decimal;

/** Parse a decimal expression. Only bracketed earning codes, decimal arithmetic and MIN/MAX are allowed. */
export function parseEarningFormula(expression: string) {
  const tokens =
    expression
      .toUpperCase()
      .match(
        /\[[A-Z0-9][A-Z0-9_-]{0,39}\]|\d+(?:\.\d+)?|MIN|MAX|[+*/(),-]|\S/g,
      ) ?? [];
  const invalid = () =>
    new BadRequestException(
      'Use numbers, earning codes in brackets, arithmetic, and MIN or MAX in the earning formula.',
    );
  if (!tokens.length || expression.length > 300 || tokens.length > 100)
    throw invalid();
  const dependencies = new Set<string>();
  let index = 0;

  function atom(): Formula {
    const token = tokens[index++];
    if (token === '(') {
      const result = sum();
      if (tokens[index++] !== ')') throw invalid();
      return result;
    }
    if (token === '-') {
      const value = atom();
      return (resolve) => value(resolve).neg();
    }
    if (token === 'MIN' || token === 'MAX') {
      if (tokens[index++] !== '(') throw invalid();
      const left = sum();
      if (tokens[index++] !== ',') throw invalid();
      const right = sum();
      if (tokens[index++] !== ')') throw invalid();
      return (resolve) =>
        token === 'MIN'
          ? Decimal.min(left(resolve), right(resolve))
          : Decimal.max(left(resolve), right(resolve));
    }
    if (token?.startsWith('[') && token.endsWith(']')) {
      const code = token.slice(1, -1);
      dependencies.add(code);
      return (resolve) => resolve(code);
    }
    if (!token || !/^\d+(?:\.\d+)?$/.test(token)) throw invalid();
    const number = new Decimal(token);
    return () => number;
  }

  function product(): Formula {
    let result = atom();
    while (tokens[index] === '*' || tokens[index] === '/') {
      const operator = tokens[index++];
      const left = result;
      const right = atom();
      result = (resolve) =>
        operator === '*'
          ? left(resolve).mul(right(resolve))
          : left(resolve).div(right(resolve));
    }
    return result;
  }

  function sum(): Formula {
    let result = product();
    while (tokens[index] === '+' || tokens[index] === '-') {
      const operator = tokens[index++];
      const left = result;
      const right = product();
      result = (resolve) =>
        operator === '+'
          ? left(resolve).add(right(resolve))
          : left(resolve).sub(right(resolve));
    }
    return result;
  }

  const calculate = sum();
  if (index !== tokens.length) throw invalid();
  return { dependencies, calculate };
}

export function earningFormulaOrder(
  expressions: Map<string, string>,
  earningCodes?: Set<string>,
) {
  const parsed = new Map(
    [...expressions].map(([code, formula]) => [
      code,
      parseEarningFormula(formula),
    ]),
  );
  const pending = new Set<string>();
  const ordered = new Map<string, ReturnType<typeof parseEarningFormula>>();
  function visit(code: string) {
    if (pending.has(code))
      throw new BadRequestException(
        `Circular earning formula involving ${code}.`,
      );
    const formula = parsed.get(code);
    if (!formula || ordered.has(code)) return;
    pending.add(code);
    for (const dependency of formula.dependencies) {
      if (earningCodes && !earningCodes.has(dependency)) {
        throw new BadRequestException(
          `${code} refers to an unavailable earning ${dependency}.`,
        );
      }
      visit(dependency);
    }
    pending.delete(code);
    ordered.set(code, formula);
  }
  for (const code of parsed.keys()) visit(code);
  return ordered;
}
