import { nodeOfType, arrayElements, redirectsOf } from "./ast-helpers.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { Lexer } from "../src/lexer.ts";
import { parse } from "../src/parser.ts";
import { print } from "../src/printer.ts";
import type { Command } from "../src/types.ts";
import { computeWordParts } from "../src/parts.ts";
import { verify } from "./verify.ts";

const getCmd = (ast: ReturnType<typeof parse>, i = 0) => nodeOfType(ast.commands[i].command, "Command");
const wp = (s: string, w: import("../src/types.ts").Word) => computeWordParts(s, w);
const args = (c: Command) => c.suffix.map((s) => nodeOfType(s, "Word").text);

function assignmentBacktickScript(source: string) {
  const ast = parse(source);
  assert.equal(ast.errors, undefined, source);
  const assignment = getCmd(ast).prefix[0];
  assert.equal(assignment.type, "Assignment", source);
  if (assignment.type !== "Assignment") throw new Error(source);
  const parts = wp(source, nodeOfType(assignment.value, "Word"));
  const expansion =
    parts?.[0]?.type === "DoubleQuoted"
      ? parts[0].parts?.find((part) => part.type === "CommandExpansion")
      : parts?.find((part) => part.type === "CommandExpansion");
  assert.equal(expansion?.type, "CommandExpansion", source);
  if (expansion?.type !== "CommandExpansion" || !expansion.script) throw new Error(source);
  return expansion.script;
}

// ── $() command substitution ─────────────────────────────────────────

test("$() inner script is parsed via CommandExpansion part", () => {
  const src = "var=$(node ./script.js)";
  const c = getCmd(parse(src));
  const assign = c.prefix[0];
  assert.equal(assign.type, "Assignment");
  const part = assign.value ? wp(src, nodeOfType(assign.value, "Word"))?.[0] : undefined;
  assert.equal(part?.type, "CommandExpansion");
  if (part?.type === "CommandExpansion") {
    const inner = nodeOfType(part.script!.commands[0].command, "Command");
    assert.equal(inner.name?.text, "node");
    assert.deepEqual(args(inner), ["./script.js"]);
  }
});

test("a comment after an ordinary nested substitution preserves its enclosing script", () => {
  const source = "echo $(echo $(printf a) # )\nprintf b)";
  const ast = parse(source);
  assert.equal(ast.errors, undefined);
  const word = nodeOfType(getCmd(ast).args[0], "Word");
  const expansion = nodeOfType(word.parts?.[0], "CommandExpansion");
  assert.equal(expansion.script?.errors, undefined);
  assert.equal(expansion.script?.commands.length, 2);
  assert.equal(nodeOfType(getCmd(expansion.script!, 1).args[0], "Word").text, "b");
  assert.equal(print(ast), source);
  assert.equal(verify(source, ast), source);
});

test("nested $() in double quotes", () => {
  const ast = parse("node --maxWorkers=\"$(node -e 'process.stdout.write(os.cpus().length.toString())')\"");
  assert.ok(ast.commands.length >= 1);
  assert.equal(ast.errors, undefined);
});

test("eval with $() in double quotes", () => {
  const ast = parse('eval "$(ssh-agent -s)"');
  assert.ok(ast.commands.length > 0);
});

test("$() with sed in variable assignment", () => {
  const ast = parse('version=$(echo "$tag" | sed "s/^v//")');
  assert.ok(ast.commands.length > 0);
});

test("adjacent $() substitutions as command name", () => {
  const ast = parse("$(echo ec)$(echo ho) split builtin");
  assert.ok(ast.commands.length > 0);
});

// ── Backticks ────────────────────────────────────────────────────────

test("backtick inner script is parsed via CommandExpansion part", () => {
  const src = "var=`node ./script.js`";
  const c = getCmd(parse(src));
  const assign = c.prefix[0];
  assert.equal(assign.type, "Assignment");
  assert.equal(assign.value ? wp(src, nodeOfType(assign.value, "Word"))?.[0].type : undefined, "CommandExpansion");
});

test("adjacent backtick substitutions", () => {
  const ast = parse("echo `echo hi`bar`echo hi`");
  assert.ok(ast.commands.length > 0);
});

test("backtick escaping: \\$ becomes $ inside backticks", () => {
  const ast = parse("echo `echo \\$HOME`");
  assert.ok(ast.commands.length > 0);
});

test("backtick escaping: \\\\ becomes \\ inside backticks", () => {
  const ast = parse("echo `echo \\\\`");
  assert.ok(ast.commands.length > 0);
});

test("backtick escaping: \\` is nested backtick", () => {
  const ast = parse("echo `echo \\`echo hi\\``");
  assert.ok(ast.commands.length > 0);
});

test("adjacent backtick substitutions form one word", () => {
  const ast = parse("echo `echo a``echo b`");
  const c = getCmd(ast);
  assert.equal(c.name?.text, "echo");
});

test("backtick in double quotes", () => {
  const ast = parse('echo "`echo hello`"');
  assert.ok(ast.commands.length > 0);
});

test("backticks inside double quotes decode escaped double quotes (#214)", () => {
  const source = 'word="`echo \\"${2}\\" | sed -e\\"s|=.*$||\\" -e\\"s|^.*opt ||\\"`"';
  const script = assignmentBacktickScript(source);
  assert.equal(script.source, 'echo "${2}" | sed -e"s|=.*$||" -e"s|^.*opt ||"');
  assert.equal(script.errors, undefined);
  assert.equal(script.commands.length, 1);
  const pipeline = script.commands[0].command;
  assert.equal(pipeline.type, "Pipeline");
  if (pipeline.type !== "Pipeline") return;
  assert.deepEqual(pipeline.operators, ["|"]);
  assert.deepEqual(
    pipeline.commands.map((command) => command.type === "Command" && command.name?.text),
    ["echo", "sed"],
  );
  const sed = pipeline.commands[1];
  assert.equal(sed.type, "Command");
  if (sed.type !== "Command") return;
  assert.deepEqual(
    sed.suffix.map((word) => nodeOfType(word, "Word").value),
    ["-es|=.*$||", "-es|^.*opt ||"],
  );
});

test("backtick double-quote decoding stays context-sensitive (#214)", () => {
  const unquoted = assignmentBacktickScript('word=`printf \\"x\\"`');
  assert.equal(unquoted.source, 'printf \\"x\\"');

  const layered = assignmentBacktickScript('word="`printf \\\\\\"x\\\\\\"`"');
  assert.equal(layered.source, 'printf \\"x\\"');

  const nonspecial = assignmentBacktickScript('word="`printf \\q`"');
  assert.equal(nonspecial.source, "printf \\q");
});

test("a comment inside backticks stops at the closing backtick (#116)", () => {
  const source = "echo `echo hey # comment` there";
  const ast = parse(source);
  const command = getCmd(ast);
  assert.equal(ast.errors, undefined);
  assert.deepEqual(
    command.suffix.map((item) => {
      const { text, pos, end } = nodeOfType(item, "Word");
      return [text, pos, end];
    }),
    [
      ["`echo hey # comment`", 5, 25],
      ["there", 26, 31],
    ],
  );
  const expansion = wp(source, nodeOfType(command.suffix[0], "Word"))?.[0];
  assert.equal(expansion?.type, "CommandExpansion");
  if (expansion?.type !== "CommandExpansion") return;
  assert.deepEqual([expansion.script?.pos, expansion.script?.end, expansion.script?.errors], [6, 24, undefined]);
  const inner = nodeOfType(expansion.script!.commands[0].command, "Command");
  assert.deepEqual([inner.pos, inner.end, inner.name?.text, ...args(inner)], [6, 14, "echo", "hey"]);
});

test("a comment-only backtick stays in the left side of a pipeline (#116)", () => {
  const source = "printf 'hey %s' `# comment` |\n  cat <<< 'there'";
  const ast = parse(source);
  assert.equal(ast.errors, undefined);
  const pipeline = nodeOfType(ast.commands[0].command, "Pipeline");
  assert.equal(pipeline.type, "Pipeline");
  assert.deepEqual(
    pipeline.commands.map((command) => [
      command.type,
      command.pos,
      command.end,
      command.type === "Command" && command.name?.text,
    ]),
    [
      ["Command", 0, 27, "printf"],
      ["Command", 32, 47, "cat"],
    ],
  );
  assert.deepEqual(pipeline.operators, ["|"]);
  const left = nodeOfType(pipeline.commands[0], "Command");
  const expansion = wp(source, nodeOfType(left.suffix[1], "Word"))?.[0];
  assert.equal(expansion?.type, "CommandExpansion");
  if (expansion?.type !== "CommandExpansion") return;
  assert.deepEqual([expansion.script?.pos, expansion.script?.end, expansion.script?.commands.length], [17, 26, 0]);
  assert.equal(expansion.script?.errors, undefined);
  const right = nodeOfType(pipeline.commands[1], "Command");
  assert.deepEqual(
    redirectsOf(right).map((redirect) => {
      const { operator, pos, end, target } = nodeOfType(redirect, "HereString");
      return [operator, pos, end, target?.text];
    }),
    [["<<<", 36, 47, "'there'"]],
  );
});

for (const [label, source, ranges] of [
  [
    "A",
    "echo 'TESTING!' 'abc'$(pwd)\"def\"",
    [
      [5, 15],
      [16, 32],
    ],
  ],
  [
    "B",
    "echo 'TESTING2!' 'abc'`pwd`\"def\"",
    [
      [5, 16],
      [17, 32],
    ],
  ],
  [
    "C",
    "echo 'TESTING3!' 'abc'\"$(pwd)\"\"def\"",
    [
      [5, 16],
      [17, 35],
    ],
  ],
  [
    "D",
    "echo 'TESTING4!' 'abc'\"`pwd`\"\"def\"",
    [
      [5, 16],
      [17, 34],
    ],
  ],
] as const) {
  test(`adjacent substitution forms exactly two arguments (#215-${label})`, () => {
    const ast = parse(source);
    const command = getCmd(ast);
    assert.equal(ast.errors, undefined);
    assert.deepEqual(
      command.suffix.map((item) => {
        const { pos, end } = nodeOfType(item, "Word");
        return [pos, end];
      }),
      ranges,
    );
    if (label !== "B") return;
    const parts = wp(source, nodeOfType(command.suffix[1], "Word"));
    assert.deepEqual(
      parts?.map(({ type, text }) => [type, text]),
      [
        ["SingleQuoted", "'abc'"],
        ["CommandExpansion", "`pwd`"],
        ["DoubleQuoted", '"def"'],
      ],
    );
    const expansion = parts?.[1];
    assert.equal(expansion?.type, "CommandExpansion");
    if (expansion?.type !== "CommandExpansion") return;
    assert.deepEqual([expansion.script?.pos, expansion.script?.end, expansion.script?.errors], [23, 26, undefined]);
    const inner = nodeOfType(expansion.script!.commands[0].command, "Command");
    assert.deepEqual([inner.type, inner.pos, inner.end, inner.name?.text], ["Command", 23, 26, "pwd"]);
  });
}

for (const [label, source, roots, scriptRange, commandRange] of [
  [
    "control",
    'echo `echo "foo"`\n\necho `echo "bar"`',
    [
      [0, 17],
      [19, 36],
    ],
    [25, 35],
    [25, 35],
  ],
  [
    "leading space",
    'echo `echo "foo"`\n\necho ` echo "bar"`',
    [
      [0, 17],
      [19, 37],
    ],
    [25, 36],
    [26, 36],
  ],
] as const) {
  test(`backticks with ${label} keep two root commands (#278)`, () => {
    const ast = parse(source);
    assert.equal(ast.errors, undefined);
    assert.deepEqual(
      ast.commands.map(({ pos, end }) => [pos, end]),
      roots,
    );
    const expansion = wp(source, nodeOfType(getCmd(ast, 1).suffix[0], "Word"))?.[0];
    assert.equal(expansion?.type, "CommandExpansion");
    if (expansion?.type !== "CommandExpansion") return;
    assert.deepEqual([expansion.script?.pos, expansion.script?.end], scriptRange);
    assert.equal(expansion.script?.errors, undefined);
    const inner = nodeOfType(expansion.script!.commands[0].command, "Command");
    assert.deepEqual([inner.pos, inner.end, inner.name?.text], [...commandRange, "echo"]);
  });
}

// ── $"..." locale strings ────────────────────────────────────────────

test('$"..." locale string', () => {
  const c = getCmd(parse('echo $"hello world"'));
  assert.equal(c.name?.text, "echo");
  assert.equal(nodeOfType(c.suffix[0], "Word").text, '$"hello world"');
});

test('$"..." with variable interpolation', () => {
  const ast = parse('echo $"Error: $file not found"');
  assert.ok(ast.commands.length > 0);
});

test('$"..." in assignment', () => {
  const ast = parse('msg=$"can\'t open"');
  assert.ok(ast.commands.length > 0);
});

// ── ${ cmd; } bash 5.3 command substitution ─────────────────────────

test("${ cmd; } recursively parsed", () => {
  const src = "echo ${ echo hello; }";
  const c = getCmd(parse(src));
  assert.equal(nodeOfType(c.suffix[0], "Word").text, "${ echo hello; }");
  const part = wp(src, nodeOfType(c.suffix[0], "Word"))?.[0];
  assert.equal(part?.type, "CommandExpansion");
  if (part?.type === "CommandExpansion") {
    assert.equal(part.script!.commands.length, 1);
    assert.equal(nodeOfType(part.script!.commands[0].command, "Command").name?.text, "echo");
  }
});

test("${ } does not interfere with ${var}", () => {
  const src = "echo ${var}";
  const c = getCmd(parse(src));
  assert.equal(nodeOfType(c.suffix[0], "Word").text, "${var}");
  assert.equal(wp(src, nodeOfType(c.suffix[0], "Word"))?.[0].type, "ParameterExpansion");
});

test("${| cmd; } recursively parsed", () => {
  const src = "echo ${| REPLY=hello; }";
  const c = getCmd(parse(src));
  assert.equal(nodeOfType(c.suffix[0], "Word").text, "${| REPLY=hello; }");
  const part = wp(src, nodeOfType(c.suffix[0], "Word"))?.[0];
  assert.equal(part?.type, "CommandExpansion");
  if (part?.type === "CommandExpansion") {
    assert.equal(part.script!.commands.length, 1);
  }
});

test("${| } does not interfere with ${var}", () => {
  const src = "echo ${var}";
  const c = getCmd(parse(src));
  assert.equal(nodeOfType(c.suffix[0], "Word").text, "${var}");
  assert.equal(wp(src, nodeOfType(c.suffix[0], "Word"))?.[0].type, "ParameterExpansion");
});

test("multiline brace command substitutions preserve their source text", () => {
  for (const src of ["echo ${\n  foo\n  bar\n}", "echo ${|\n  foo\n  bar\n}"]) {
    const ast = parse(src);
    const word = nodeOfType(getCmd(ast).suffix[0], "Word");
    const part = wp(src, word)?.[0];
    assert.equal(part?.type, "CommandExpansion");
    assert.equal(part?.text, src.slice(5));
    assert.equal(word.value, src.slice(5));
    assert.equal(print(ast), src);
  }
});

test("nested multiline brace command substitutions stay structured (#301)", () => {
  const src = 'echo "${\n  echo "${\n    echo foo\n  }"\n}"';
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  const command = getCmd(ast);
  const outerQuoted = wp(src, nodeOfType(command.suffix[0], "Word"))?.[0];
  assert.equal(outerQuoted?.type, "DoubleQuoted");
  if (outerQuoted?.type !== "DoubleQuoted") return;
  const outer = outerQuoted.parts[0];
  assert.equal(outer.type, "CommandExpansion");
  if (outer.type !== "CommandExpansion" || !outer.script) return;
  assert.deepEqual([outer.script.pos, outer.script.end], [11, 37]);

  const outerCommand = nodeOfType(outer.script.commands[0].command, "Command");
  const innerQuoted = wp(src, nodeOfType(outerCommand.suffix[0], "Word"))?.[0];
  assert.equal(innerQuoted?.type, "DoubleQuoted");
  if (innerQuoted?.type !== "DoubleQuoted") return;
  const inner = innerQuoted.parts[0];
  assert.equal(inner.type, "CommandExpansion");
  if (inner.type !== "CommandExpansion" || !inner.script) return;
  assert.deepEqual([inner.script.pos, inner.script.end], [24, 32]);
  assert.equal(nodeOfType(inner.script.commands[0].command, "Command").name?.text, "echo");
});

// ── case inside $() ─────────────────────────────────────────────────

test("case pattern ) inside $() does not close substitution", () => {
  const ast = parse("echo $(case $x in a) echo A;; esac)");
  assert.equal(ast.commands.length, 1);
  const c = getCmd(ast);
  assert.equal(c.name?.text, "echo");
  const src1 = "echo $(case $x in a) echo A;; esac)";
  const part = wp(src1, nodeOfType(c.suffix[0], "Word"))?.[0];
  assert.equal(part?.type, "CommandExpansion");
  if (part?.type === "CommandExpansion") {
    const inner = part.script!;
    assert.equal(inner.commands.length, 1);
    const cs = nodeOfType(inner.commands[0].command, "Case");
    assert.equal(cs.type, "Case");
    assert.equal(nodeOfType(cs.items[0].body.commands[0].command, "Command").name?.text, "echo");
  }
});

test("nested case in $() with multiple patterns", () => {
  const src = "echo $(foo=a; case $foo in [0-9]) echo number;; [a-z]) echo letter;; esac)";
  const ast = parse(src);
  assert.equal(ast.commands.length, 1);
  const c = getCmd(ast);
  assert.equal(c.name?.text, "echo");
  assert.equal(wp(src, nodeOfType(c.suffix[0], "Word"))?.[0].type, "CommandExpansion");
});

// ── heredocs inside $() ──────────────────────────────────────────────

test('apostrophe in quoted-delimiter heredoc inside "$()" (#4)', () => {
  const src = `echo "$(cat <<'E'\nit's\nE\n)"`;
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  assert.equal(verify(src, ast), src);
});

test('heredoc inside "$()" resolves inner script and body', () => {
  const src = `echo "$(cat <<'E'\nit's\nE\n)"`;
  const dq = wp(src, nodeOfType(getCmd(parse(src)).suffix[0], "Word"))?.[0];
  assert.equal(dq?.type, "DoubleQuoted");
  if (dq?.type === "DoubleQuoted") {
    const part = dq.parts[0];
    assert.equal(part.type, "CommandExpansion");
    if (part.type === "CommandExpansion") {
      const inner = nodeOfType(part.script!.commands[0].command, "Command");
      assert.equal(inner.name?.text, "cat");
      assert.equal(nodeOfType(redirectsOf(inner)[0], "HereDoc").body.text, "it's\n");
      assert.equal(nodeOfType(redirectsOf(inner)[0], "HereDoc").delimiter?.quoted, true);
    }
  }
});

test('apostrophe in unquoted-delimiter heredoc inside "$()"', () => {
  const src = `echo "$(cat <<E\nit's\nE\n)"`;
  assert.equal(parse(src).errors, undefined);
});

test("$() with heredoc ends at closing paren", () => {
  const src = `echo $(cat <<'E'\nit's\nE\n) after`;
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  const c = getCmd(ast);
  assert.equal(c.suffix.length, 2);
  assert.equal(nodeOfType(c.suffix[1], "Word").text, "after");
});

test('double quote in heredoc body inside "$()"', () => {
  const src = `echo "$(cat <<'E'\nsay "hi\nE\n)"`;
  assert.equal(parse(src).errors, undefined);
});

test('backtick in heredoc body inside "$()"', () => {
  const src = "echo \"$(cat <<'E'\nback ` tick\nE\n)\"";
  assert.equal(parse(src).errors, undefined);
});

test('<<- heredoc with tab-indented delimiter inside "$()"', () => {
  const src = `echo "$(cat <<-'E'\n\tit's\n\tE\n)"`;
  assert.equal(parse(src).errors, undefined);
});

test('two heredocs inside "$()"', () => {
  const src = `echo "$(cat <<A <<B\nit's a\nA\nit's b\nB\n)"`;
  assert.equal(parse(src).errors, undefined);
});

test("unterminated heredoc before bare ) errors like bash", () => {
  // bash: only a `delimiter)` line rescues an unterminated heredoc; a bare `)`
  // line does not (unexpected EOF while looking for matching `)')
  assert.ok(parse(`echo "$(cat <<B\n) after"`).errors);
  assert.ok(parse(`echo "$(cat <<A <<B\nA\n) after"`).errors);
});

test("heredoc inside <() process substitution", () => {
  const src = `cat <(cat <<'E'\nit's\nE\n)`;
  assert.equal(parse(src).errors, undefined);
});

test("continued heredoc operators keep closing parentheses inside the body", () => {
  const continuation = "\\\n";
  for (const opener of ["<(", ">(", "$("]) {
    for (const [operator, spelling, indent] of [
      ["<<", `<${continuation}<`, ""],
      ["<<-", `<${continuation}<${continuation}-`, "\t"],
    ]) {
      const source = `cat ${opener}cat ${spelling}EOF\n${indent})\n${indent}EOF\n)`;
      const ast = parse(source);
      assert.equal(ast.errors, undefined, source);
      const part = nodeOfType(
        nodeOfType(getCmd(ast).args[0], "Word").parts?.[0],
        "CommandExpansion",
        "ProcessSubstitution",
      );
      assert.ok(part.script);
      assert.equal(part.script.errors, undefined);
      const heredoc = nodeOfType(redirectsOf(getCmd(part.script))[0], "HereDoc");
      assert.equal(heredoc.operator, operator);
      assert.equal(heredoc.body.text, indent + ")\n");
      assert.equal(heredoc.delimiter?.value, "EOF");
      assert.equal(print(ast), source);
    }
  }
});

test("a continued here-string inside a substitution leaves the following command intact", () => {
  const source = "cat <(cat <<\\\n< word\nprintf done)";
  const ast = parse(source);
  assert.equal(ast.errors, undefined);
  const part = nodeOfType(nodeOfType(getCmd(ast).args[0], "Word").parts?.[0], "ProcessSubstitution");
  assert.ok(part.script);
  assert.equal(part.script.errors, undefined);
  assert.equal(redirectsOf(getCmd(part.script))[0].type, "HereString");
  assert.equal(getCmd(part.script, 1).name?.value, "printf");
  assert.equal(print(ast), source);
});

test('herestring inside "$()" is not a heredoc', () => {
  const src = `echo "$(cat <<< word\necho done)"`;
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  assert.equal(verify(src, ast), src);
});

test('arithmetic shift inside multi-line "$()" is not a heredoc', () => {
  const src = `echo "$(x=$((1<<2))\necho $x)"`;
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  assert.equal(verify(src, ast), src);
});

test('arithmetic command shift inside multi-line "$()" is not a heredoc', () => {
  const src = `echo "$( ((x<<=2))\necho $x )"`;
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  assert.equal(verify(src, ast), src);
});

test('adjacent (( as nested subshells inside "$()"', () => {
  // bash retries failed arithmetic as a subshell — the extent scan must not
  // assume (( is arithmetic
  const src = 'echo "$( ((echo a); echo b) )"';
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  assert.equal(verify(src, ast), src);
});

test("quoted << in case pattern inside $()", () => {
  const src = `echo "$(case "a<<b" in\n"a<<b") echo hi;;\nesac)"`;
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  assert.equal(verify(src, ast), src);
});

test("unquoted << in case pattern errors like bash", () => {
  // bash: syntax error near unexpected token `<<' — << is a heredoc operator
  // even in pattern position
  const src = `echo "$(case x in\nfoo<<bar)\necho hi\n;;\nesac)"`;
  assert.ok(parse(src).errors);
});

test("<< inside a comment in $() is inert", () => {
  const src = `echo "$(# <<E\n)"`;
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  assert.equal(verify(src, ast), src);
});

test("quotes inside a comment in $() are inert", () => {
  const src = `echo "$(# it's\nls)"`;
  assert.equal(parse(src).errors, undefined);
});

test("comment after command in $() hides <<", () => {
  const src = `echo "$(echo x; # <<E\necho y)"`;
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  assert.equal(verify(src, ast), src);
});

test("heredoc with trailing comment inside $()", () => {
  const src = `echo "$(cat <<E # it's\nbody\nE\n)"`;
  assert.equal(parse(src).errors, undefined);
});

test("mid-word # in $() is not a comment", () => {
  const src = `echo "$(echo a#')\n')"`;
  assert.equal(parse(src).errors, undefined);
});

function assertHashLiteralInCommandSubstitution(src: string, expected: string[]) {
  const ast = parse(src);
  assert.equal(ast.errors, undefined, src);
  const part = wp(src, nodeOfType(getCmd(ast).suffix[0], "Word"))?.[0];
  assert.equal(part?.type, "CommandExpansion", src);
  if (part?.type !== "CommandExpansion") return;
  assert.equal(part.script?.errors, undefined, src);
  const inner = nodeOfType(part.script?.commands[0].command, "Command");
  assert.equal(inner.name?.text, "echo", src);
  assert.deepEqual(args(inner), expected, src);
}

test("escaped whitespace keeps a following # literal inside $() (#68)", () => {
  assertHashLiteralInCommandSubstitution("echo $(echo \\ # hi)", ["\\ #", "hi"]);
});

test("closing substitution keeps a following # literal inside $() (#68)", () => {
  assertHashLiteralInCommandSubstitution("echo $(echo $(true)# hi)", ["$(true)#", "hi"]);
});

test("a continued command substitution stays structured inside $()", () => {
  const source = "echo $(echo $\\\n(true)# hi)";
  const ast = parse(source);
  assert.equal(ast.errors, undefined);
  assert.deepEqual(
    ast.commands.map(({ pos, end }) => [pos, end]),
    [[0, 26]],
  );

  const outerWord = nodeOfType(getCmd(ast).suffix[0], "Word");
  assert.deepEqual(
    [outerWord.text, outerWord.value, outerWord.pos, outerWord.end],
    ["$(echo $\\\n(true)# hi)", "$(echo $\\\n(true)# hi)", 5, 26],
  );

  const outer = outerWord.parts?.[0];
  assert.equal(outer?.type, "CommandExpansion");
  if (outer?.type !== "CommandExpansion" || !outer.script) return;
  assert.deepEqual(
    [outer.text, "inner" in outer, "innerStart" in outer, outer.script.pos, outer.script.end, outer.script.errors],
    ["$(echo $\\\n(true)# hi)", false, false, 7, 25, undefined],
  );

  const innerCommand = nodeOfType(outer.script.commands[0].command, "Command");
  assert.deepEqual(
    [innerCommand.type, innerCommand.pos, innerCommand.end, innerCommand.name?.text],
    ["Command", 7, 25, "echo"],
  );
  assert.deepEqual(
    innerCommand.suffix.map((item) => {
      const { text, value, pos, end } = nodeOfType(item, "Word");
      return [text, value, pos, end];
    }),
    [
      ["$\\\n(true)#", "$(true)#", 12, 22],
      ["hi", "hi", 23, 25],
    ],
  );

  const innerWord = nodeOfType(innerCommand.suffix[0], "Word");
  const innerLexer = new Lexer(source, innerWord.pos, innerWord.end);
  const unresolvedInner = innerLexer.buildWordParts(innerWord.pos)?.[0];
  assert.equal(unresolvedInner?.type, "CommandExpansion");
  if (unresolvedInner?.type !== "CommandExpansion") return;
  assert.deepEqual(
    [unresolvedInner.text, "inner" in unresolvedInner, "innerStart" in unresolvedInner],
    ["$\\\n(true)", false, false],
  );

  const innerParts = innerWord.parts;
  assert.deepEqual(
    innerParts?.map(({ type, text }) => [type, text]),
    [
      ["CommandExpansion", "$\\\n(true)"],
      ["Literal", "#"],
    ],
  );
  const nested = innerParts?.[0];
  assert.equal(nested?.type, "CommandExpansion");
  if (nested?.type !== "CommandExpansion" || !nested.script) return;
  assert.deepEqual([nested.script.pos, nested.script.end, nested.script.errors], [16, 20, undefined]);
  const nestedCommand = nodeOfType(nested.script.commands[0].command, "Command");
  assert.deepEqual(
    [nestedCommand.pos, nestedCommand.end, nestedCommand.type, nestedCommand.name?.text],
    [16, 20, "Command", "true"],
  );
  assert.equal(verify(source, ast), source);
  assert.equal(print(ast), source);
  assert.equal(print(parse(print(ast))), source);
});

test("a continued command substitution is one direct word", () => {
  const source = "echo $\\\n(true)# hi";
  const ast = parse(source);
  assert.equal(ast.errors, undefined);
  const command = getCmd(ast);
  assert.deepEqual([command.pos, command.end, command.name?.text], [0, 18, "echo"]);
  assert.deepEqual(
    command.suffix.map((item) => {
      const { text, value, pos, end } = nodeOfType(item, "Word");
      return [text, value, pos, end];
    }),
    [
      ["$\\\n(true)#", "$(true)#", 5, 15],
      ["hi", "hi", 16, 18],
    ],
  );
  const expansion = nodeOfType(command.suffix[0], "Word").parts?.[0];
  assert.equal(expansion?.type, "CommandExpansion");
  if (expansion?.type !== "CommandExpansion" || !expansion.script) return;
  assert.deepEqual(
    [expansion.text, expansion.script.pos, expansion.script.end, expansion.script.errors],
    ["$\\\n(true)", 9, 13, undefined],
  );

  const repeatedSource = "echo $\\\n\\\n(true)";
  const repeatedAst = parse(repeatedSource);
  assert.equal(repeatedAst.errors, undefined);
  const repeatedWord = nodeOfType(getCmd(repeatedAst).suffix[0], "Word");
  assert.deepEqual(
    [repeatedWord.text, repeatedWord.value, repeatedWord.pos, repeatedWord.end],
    ["$\\\n\\\n(true)", "$(true)", 5, 16],
  );
  const repeated = repeatedWord.parts?.[0];
  assert.equal(repeated?.type, "CommandExpansion");
  if (repeated?.type !== "CommandExpansion" || !repeated.script) return;
  assert.deepEqual(
    [repeated.text, repeated.script.pos, repeated.script.end, repeated.script.errors],
    ["$\\\n\\\n(true)", 11, 15, undefined],
  );
});

test("continued command-substitution scanning stays linear", () => {
  const value = "x=$(" + "\\\n".repeat(512) + "echo hi)";
  let reads = 0;
  const source = new Proxy(Object(value), {
    get(target, property) {
      if (property === "charCodeAt") {
        return (index: number) => {
          reads++;
          return value.charCodeAt(index);
        };
      }
      const member = Reflect.get(target, property, target);
      return typeof member === "function" ? member.bind(value) : member;
    },
  }) as unknown as string;

  const ast = parse(source);
  assert.equal(ast.errors, undefined);
  assert.equal(ast.commands.length, 1);
  assert.ok(reads > 512, `expected more than 512 character reads, received ${reads}`);
  assert.ok(reads < 10_000, `expected fewer than 10000 character reads, received ${reads}`);
});

test("an unescaped newline after $ does not join a command substitution", () => {
  const source = "echo $\n(true)";
  const ast = parse(source);
  assert.equal(ast.errors, undefined);
  assert.deepEqual(
    ast.commands.map(({ pos, end, command }) => [pos, end, command.type]),
    [
      [0, 6, "Command"],
      [7, 13, "Subshell"],
    ],
  );
  const dollar = nodeOfType(getCmd(ast).suffix[0], "Word");
  assert.deepEqual([dollar.text, dollar.value, dollar.pos, dollar.end, dollar.parts], ["$", "$", 5, 6, undefined]);
});

test("array-like assignment keeps an adjacent # literal inside $() (#68)", () => {
  const src = "echo $(a=(x)# ) tail";
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  const outer = getCmd(ast);
  assert.deepEqual(args(outer), ["$(a=(x)# )", "tail"]);
  const part = wp(src, nodeOfType(outer.suffix[0], "Word"))?.[0];
  assert.equal(part?.type, "CommandExpansion");
  if (part?.type !== "CommandExpansion") return;
  assert.ok(part.script);
  if (!part.script) return;
  const assignment = nodeOfType(part.script.commands[0].command, "Command").prefix[0];
  assert.equal(assignment.type, "Assignment");
  if (assignment.type !== "Assignment") return;
  assert.equal(assignment.text, "a=(x)#");
  assert.equal(nodeOfType(assignment.value, "Word").text, "(x)#");
  assert.equal(arrayElements(assignment), undefined);
});

test("comment in single-line $() swallows the paren like bash", () => {
  // bash: the comment runs to a newline, so `)` inside it does not close
  const src = `echo "$(# c)"`;
  assert.ok(parse(src).errors);
});

test("heredoc delimiter directly before closing paren", () => {
  // bash accepts `E)` with a warning: the substitution's closing paren acts
  // as end-of-file for the heredoc
  const src = `echo "$(cat <<E\nhi\nE)"`;
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  assert.equal(verify(src, ast), src);
  const dq = wp(src, nodeOfType(getCmd(ast).suffix[0], "Word"))?.[0];
  assert.equal(dq?.type, "DoubleQuoted");
  if (dq?.type === "DoubleQuoted") {
    assert.equal(dq.parts[0].type, "CommandExpansion");
    if (dq.parts[0].type === "CommandExpansion") {
      const inner = nodeOfType(dq.parts[0].script!.commands[0].command, "Command");
      assert.equal(nodeOfType(redirectsOf(inner)[0], "HereDoc").body.text, "hi\n");
    }
  }
});

test("delimiter+paren line ends heredoc even with exact line later", () => {
  // bash: empty body, substitution closes at the first `)`, remainder is
  // literal text inside the double quotes
  const src = `echo "$(cat <<E\nE) oops\nE\n)"`;
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  assert.equal(verify(src, ast), src);
});

test("delimiter-prefixed body line does not end heredoc", () => {
  const src = `echo "$(cat <<E\nError: x\nE\n)"`;
  const ast = parse(src);
  assert.equal(ast.errors, undefined);
  const dq = wp(src, nodeOfType(getCmd(ast).suffix[0], "Word"))?.[0];
  assert.equal(dq?.type, "DoubleQuoted");
  if (dq?.type === "DoubleQuoted") {
    assert.equal(dq.parts[0].type, "CommandExpansion");
    if (dq.parts[0].type === "CommandExpansion") {
      const inner = nodeOfType(dq.parts[0].script!.commands[0].command, "Command");
      assert.equal(nodeOfType(redirectsOf(inner)[0], "HereDoc").body.text, "Error: x\n");
    }
  }
});

// The substitution extent scanner treats `)` as a case-pattern terminator while a `case` is
// open, so it must also account for parentheses that genuinely pair up inside one: the
// optional leading `(` on a pattern, an extglob group, and any subshell in a case body.
test("parentheses inside a case inside $() stay balanced", () => {
  const cases = [
    "x=$(case y in (a) z;; esac)",
    "x=$(case y in a) (echo 1);; esac)",
    "x=$(case y in a) z;; esac)",
    "x=$(case y in a) case z in (b) :;; esac;; esac)",
    'x="$(case y in (a) z;; esac)"',
    "x=$(case $(f) in a) :;; esac)",
    "x=$( (echo 1); case y in a) :;; esac )",
    "x=$(case y in a) :;; esac; (echo 1))",
    "x=$(case esac in (esac) echo esac;; esac)",
  ];
  for (const source of cases) {
    const ast = parse(source);
    assert.equal(ast.errors, undefined, source);
    assert.equal(ast.commands.length, 1, source);
    assert.equal(ast.commands[0].end, source.length, source);
    verify(source, ast);
  }
});

// `$((` opens an arithmetic expansion only when the inner parenthesis pair is immediately
// followed by `)`, the same lexical rule bash uses for a `((` command. Otherwise it is a
// command substitution whose body happens to start with a subshell: `$((echo hi) 2>/dev/null)`
// prints hi.
test("$(( is a command substitution unless the inner pair closes it", () => {
  const arithmetic = ["echo $((1+2))", "echo $(((1)))", "echo $(( (1) ))", "echo $((16#ff))"];
  for (const source of arithmetic) {
    const ast = parse(source);
    assert.equal(ast.errors, undefined, source);
    assert.deepEqual(
      wp(source, nodeOfType(getCmd(ast).suffix[0], "Word"))?.map((p) => p.type),
      ["ArithmeticExpansion"],
      source,
    );
  }

  const substitutions: [string, string][] = [
    ["echo $((echo hi) 2>/dev/null)", "Redirected"],
    ["echo $((a) || (b))", "AndOr"],
    ["echo $((a); b)", "Subshell"],
  ];
  for (const [source, inner] of substitutions) {
    const ast = parse(source);
    assert.equal(ast.errors, undefined, source);
    const part = wp(source, nodeOfType(getCmd(ast).suffix[0], "Word"))?.[0];
    assert.equal(part?.type, "CommandExpansion", source);
    assert.equal(part?.type === "CommandExpansion" && part.script?.commands[0].command.type, inner, source);
  }
});

test("case is a keyword in a substitution only at a real word boundary", () => {
  // Only a metacharacter ends a word, so `{case`, `"x"case` and `$xcase` are single words
  // and bash reports them as command-not-found rather than opening a case statement.
  for (const source of ['"$({case x in)"', "$({case x in)", "$(x{case x in)", "$($case x in)", '$("x"case x in)'])
    assert.equal(parse(source).errors, undefined, source);

  // A genuine case statement still tracks, so its `)` does not close the substitution.
  for (const source of ["$(case x in a) :;; esac)", "x=$(case v in (a) b;; esac)"])
    assert.equal(parse(source).errors, undefined, source);

  // And an unterminated one is still an error, as it is in bash.
  assert.ok(parse("$(a\ncase x in)").errors);
});

function assertSubstitutionArgument(word: string) {
  const source = `echo ${word} tail`;
  const ast = parse(source);
  assert.equal(ast.errors, undefined, source);
  assert.deepEqual(args(getCmd(ast)), [word, "tail"], source);
  assert.equal(verify(source, ast), source);
}

test("case as a command argument does not affect the substitution boundary (#30)", () => {
  for (const word of [
    "$(echo case)",
    "<(echo case)",
    '"$(echo case)"',
    "$(echo case)$(echo y)",
    "$(echo $(echo case) case)",
    "$(echo in case)",
    "$(echo case <(:)#x)",
    "$(x=1 case)",
    "$(>f case)",
    "$(echo 2>&1 case)",
    "$(echo $((a|(1))) case x in a)",
    "$(((a|(1))); echo case x in a)",
    "$([[ case == x ]])",
    "$(a=(case x); echo)",
    "$(case x in a) echo case;; esac)",
    "$(case x in a) echo case esac;; b) :;; esac)",
    "$(echo case esac $(echo $(!(foo)# ) case\n:)))",
  ])
    assertSubstitutionArgument(word);

  // Bash rejects the `;;` after an argument named case; the substitution's script reports it.
  const rejected = getCmd(parse("echo $(echo case x in a) b;; esac)")).args[0];
  assert.ok(nodeOfType(nodeOfType(rejected, "Word").parts?.[0], "CommandExpansion").script?.errors);
});

test("case statements in every command position keep their substitution boundary", () => {
  for (const word of [
    "$(case x in esac)",
    "$(case x\nin\na) :;;\nesac)",
    "$(! case x in a) :;; esac)",
    "$(time -p case x in a) :;; esac)",
    "$(if case x in a) :;; esac; then :; fi)",
    "$(if :; then case x in a) :;; esac; else case x in a) :;; esac; fi)",
    "$(while case x in a) break;; esac; do case x in a) :;; esac; done)",
    "$(: && case x in a) :;; esac || case x in a) :;; esac)",
    "$(case x in a) :;; esac | case y in b) :;; esac)",
    "$({ case x in a) :;; esac; })",
    "$( (case x in a) :;; esac) )",
    "$(f() { case x in a) :;; esac; }; f)",
    "$(f() case x in a) :;; esac)",
    "$(function f { case x in a) :;; esac; }; f)",
    "$(coproc N { case x in a) :;; esac; })",
    "$(case x in a) (case y in b) :;; esac);; esac)",
    "$(case x in a) case y in b) :;; esac;; esac)",
    "$(case x in a) :;& b) :;;& c) :; esac)",
    "$(cat <<E\nx\nE\ncase x in a) :;; esac)",
    "$(# comment\ncase x in a) :;; esac)",
  ])
    assertSubstitutionArgument(word);
});

test("case and esac that are not plainly command arguments keep their keyword tracking", () => {
  for (const word of [
    "$(case x in a) case y in esac esac)",
    "$(case x in a) if :; then :; fi esac)",
    "$(case x in a) { :; } esac)",
    "$(echo ${ case x in a) :;; esac; })",
    "$(case @(a|b) in esac)",
    "$(case x in a) [[ case && esac ]];; b) :;; esac)",
    "$(for i do case x in a) :;; esac; done)",
    "$(select i do case x in a) break;; esac; done)",
    "$(time echo case esac in)",
    "$(time echo case; echo esac)",
    "$(function case { :; }; echo esac)",
    "$(case <(:) in a) :;; esac)",
    "$(case x in a) :;\\\n; case) echo esac;; esac)",
    "$(echo \\>|case x in a) :;; esac)",
    "$(echo case; case x in a) echo esac;; b) :;; esac)",
  ])
    assertSubstitutionArgument(word);

  const ast = parse(": $(case x in esac\\\n)\necho after");
  assert.equal(ast.errors, undefined);
  assert.equal(ast.commands.length, 2);
});

test("a case statement does not hide a later command behind a commented brace", () => {
  const ast = parse("echo $(case x in esac; echo ${ : # {\n}) after\necho $(echo }) tail");
  assert.equal(ast.errors, undefined);
  assert.equal(ast.commands.length, 2);
});

test("nesting limits inside a case statement are reported on the enclosing script", () => {
  let inner = "echo leaf";
  for (let i = 0; i < 257; i++) inner = `echo $(${inner})`;
  const ast = parse(`echo $(case x in a) ${inner};; esac)`);
  assert.equal(ast.errors?.[0]?.message, "maximum command substitution nesting depth exceeded");
});

test("a $(( extent ignores comments, a $( ( extent does not", () => {
  // Bash finds a `$((` construct's extent with its arithmetic scanner, where `#` is an
  // ordinary character, and keeps that extent even when the body is a command list.
  for (const source of [
    "$(($())#)",
    'echo "$((echo x)#)"',
    'echo "$((echo A)# )"',
    'echo "$((echo A) #)"',
    'echo "$(($()) #)"',
    'echo "$(($())#x)"',
  ])
    assert.equal(parse(source).errors, undefined, source);

  // With a space after `$(` the arithmetic scanner never ran, so `#` opens a comment and
  // swallows the closing paren — and a process substitution is not a `$((` extent either.
  for (const source of ['echo "$( (echo A)#)"', 'echo "$( (echo A) #)"', 'echo "$(echo A #B)"', "<((a)#)"])
    assert.ok(parse(source).errors, source);
});
