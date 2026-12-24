import sys
import io
import re
import json
import math
from pycparser import c_parser, c_ast, c_generator

sys.setrecursionlimit(5000)


def clean_id(s):
    return re.sub(r'\W+', '_', str(s))


def remove_comments(text):
    pattern = r'//.*?$|/\*.*?\*/'
    return re.sub(
        pattern,
        lambda m: re.sub(r'[^\n]', ' ', m.group(0)) if m.group(0).startswith('/*') else '',
        text,
        flags=re.S | re.M
    )


def _split_code_and_strings(line):
    """文字列・文字リテラルと通常コード部分を分離して返す"""
    tokens = []
    pattern = r'("(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\')'
    pos = 0
    for m in re.finditer(pattern, line):
        if m.start() > pos:
            tokens.append((False, line[pos:m.start()]))
        tokens.append((True, m.group(0)))
        pos = m.end()
    if pos < len(line):
        tokens.append((False, line[pos:]))
    return tokens


def _replace_outside_strings(line, pattern_str, repl_fn):
    parts = []
    changed = False
    for is_str, seg in _split_code_and_strings(line):
        if is_str:
            parts.append(seg)
        else:
            new_seg, n = re.subn(pattern_str, repl_fn, seg)
            if n > 0:
                changed = True
            parts.append(new_seg)
    return "".join(parts), changed


def _expand_func_macro_in_segment(seg, name, params, body):
    """関数形式マクロ NAME(a, b) を展開する（括弧のネストを考慮）"""
    pattern = re.compile(r'\b' + re.escape(name) + r'\s*\(')
    out = []
    idx = 0
    changed = False
    while idx < len(seg):
        m = pattern.search(seg, idx)
        if not m:
            out.append(seg[idx:])
            break
        out.append(seg[idx:m.start()])
        start_args = m.end()
        depth = 1
        cur = start_args
        args = []
        arg_start = start_args
        while cur < len(seg) and depth > 0:
            ch = seg[cur]
            if ch == '(':
                depth += 1
            elif ch == ')':
                depth -= 1
                if depth == 0:
                    args.append(seg[arg_start:cur].strip())
            elif ch == ',' and depth == 1:
                args.append(seg[arg_start:cur].strip())
                arg_start = cur + 1
            cur += 1
        if depth != 0 or (len(params) > 0 and len(args) != len(params)):
            out.append(seg[m.start():cur])
            idx = cur
            continue
        expanded = body
        for p, a in zip(params, args):
            expanded = re.sub(r'\b' + re.escape(p) + r'\b', lambda _: f'({a})', expanded)
        out.append(expanded)
        changed = True
        idx = cur
    return "".join(out), changed


def preprocess_browser(txt):
    """
    行番号を元のソースコードと一致させたまま前処理を行い、
    マクロ定義一覧と各行のマクロ展開情報を収集する。
    """
    raw_lines = txt.replace('\r\n', '\n').split('\n')
    no_comments = remove_comments(txt.replace('\r\n', '\n'))
    nc_lines = no_comments.split('\n')

    macro_defs = {}          # name -> numeric value (object-like numeric macros)
    macro_meta_list = []     # 全マクロ定義のメタ情報
    macro_meta_map = {}      # name -> meta dict
    macro_usages_by_line = {}
    processed_lines = []

    for line_idx, line in enumerate(nc_lines):
        line_num = line_idx + 1
        raw_line = raw_lines[line_idx] if line_idx < len(raw_lines) else line
        stripped = line.strip()

        # 関数形式マクロ: #define NAME(a, b) body
        m_func = re.match(r'^[ \t]*#[ \t]*define\s+(\w+)\(([^)]*)\)\s+(.+?)\s*$', line)
        if m_func:
            name, params_str, body = m_func.groups()
            params = [p.strip() for p in params_str.split(',') if p.strip()]
            meta = {
                'name': name,
                'is_func': True,
                'params': params,
                'replacement': body.strip(),
                'def_line': line_num,
                'def_text': raw_line.strip(),
                'numeric': False,
                'value': None,
            }
            macro_meta_list.append(meta)
            macro_meta_map[name] = meta
            processed_lines.append("")
            continue

        # オブジェクト形式マクロ: #define NAME value
        m_obj = re.match(r'^[ \t]*#[ \t]*define\s+(\w+)\s+(.+?)\s*$', line)
        if m_obj:
            name, value_str = m_obj.groups()
            value_clean = value_str.strip()
            is_simple_num = bool(re.match(r'^[+-]?(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d+)?)$', value_clean))
            v_parsed = None
            if is_simple_num:
                try:
                    if value_clean.lower().startswith(('0x', '+0x', '-0x')):
                        v_parsed = int(value_clean, 0)
                    elif '.' in value_clean:
                        v_parsed = float(value_clean)
                    else:
                        v_parsed = int(value_clean)
                except ValueError:
                    is_simple_num = False

            meta = {
                'name': name,
                'is_func': False,
                'params': [],
                'replacement': value_clean,
                'def_line': line_num,
                'def_text': raw_line.strip(),
                'numeric': is_simple_num,
                'value': v_parsed,
            }
            macro_meta_list.append(meta)
            macro_meta_map[name] = meta

            if is_simple_num:
                macro_defs[name] = v_parsed
                if isinstance(v_parsed, float):
                    processed_lines.append(f"const double {name} = {v_parsed};")
                else:
                    processed_lines.append(f"const int {name} = {v_parsed};")
            else:
                processed_lines.append("")
            continue

        if stripped.startswith('#'):
            processed_lines.append("")
            continue

        # 通常行：定義済みマクロの使用検出および展開
        code_for_parser = line
        expanded_display = raw_line
        used_on_line = []

        for meta in macro_meta_list:
            mname = meta['name']
            if meta['is_func']:
                # コード側・表示側どちらも展開
                parts_p, ch_p = [], False
                for is_str, seg in _split_code_and_strings(code_for_parser):
                    if is_str:
                        parts_p.append(seg)
                    else:
                        ns, c = _expand_func_macro_in_segment(seg, mname, meta['params'], meta['replacement'])
                        if c:
                            ch_p = True
                        parts_p.append(ns)
                if ch_p:
                    code_for_parser = "".join(parts_p)
                    parts_d = []
                    for is_str, seg in _split_code_and_strings(expanded_display):
                        if is_str:
                            parts_d.append(seg)
                        else:
                            ns, _ = _expand_func_macro_in_segment(seg, mname, meta['params'], meta['replacement'])
                            parts_d.append(ns)
                    expanded_display = "".join(parts_d)
                    used_on_line.append({
                        'name': mname,
                        'is_func': True,
                        'params': meta['params'],
                        'def_line': meta['def_line'],
                        'def_text': meta['def_text'],
                        'replacement': meta['replacement'],
                    })
            else:
                pat = r'\b' + re.escape(mname) + r'\b'
                new_disp, ch_d = _replace_outside_strings(
                    expanded_display, pat, lambda _, r=meta['replacement']: r
                )
                if ch_d:
                    expanded_display = new_disp
                    if not meta['numeric']:
                        code_for_parser, _ = _replace_outside_strings(
                            code_for_parser, pat, lambda _, r=meta['replacement']: r
                        )
                    used_on_line.append({
                        'name': mname,
                        'is_func': False,
                        'params': [],
                        'def_line': meta['def_line'],
                        'def_text': meta['def_text'],
                        'replacement': meta['replacement'],
                    })

        if used_on_line:
            macro_usages_by_line[str(line_num)] = {
                'line': line_num,
                'raw_line': raw_line,
                'expanded_line': expanded_display,
                'items': used_on_line,
            }

        processed_lines.append(code_for_parser)

    code = "\n".join(processed_lines)
    return code, macro_defs, macro_meta_list, macro_usages_by_line


class InfiniteLoopException(Exception):
    pass


class ScanfInputException(Exception):
    pass


class WaitingForInputException(Exception):
    def __init__(self, info):
        super().__init__("scanf入力待機中")
        self.info = info


class BreakException(Exception):
    pass


class ContinueException(Exception):
    pass


def has_target_types(ast, target_types=('int', 'float', 'double')):
    """AST内に int, float, double のいずれかが含まれているか確認する"""
    found = False

    class TypeChecker(c_ast.NodeVisitor):
        def visit_IdentifierType(self, node):
            nonlocal found
            if any(t in target_types for t in node.names):
                found = True

    TypeChecker().visit(ast)
    return found


def _extract_decl_type_str(decl_node):
    """Declノードから型名文字列（int / float / double / char* 等）を抽出する"""
    gen = c_generator.CGenerator()
    t = decl_node.type
    parts = []
    ptr_depth = 0
    while isinstance(t, (c_ast.PtrDecl, c_ast.ArrayDecl)):
        ptr_depth += 1
        t = t.type
    if isinstance(t, c_ast.TypeDecl) and isinstance(t.type, c_ast.IdentifierType):
        base = " ".join(t.type.names)
        return base + ("*" * ptr_depth)
    return gen.visit(decl_node)


def detect_entry_args(ast):
    """
    エントリポイント（main、またはmainがない場合は先頭関数）の引数を検出し、
    実行の瞬間に入力すべき引数仕様を返す。
    """
    funcs = {}
    first_func = None
    for ext in ast.ext:
        if isinstance(ext, c_ast.FuncDef):
            fname = ext.decl.name
            funcs[fname] = ext
            if first_func is None:
                first_func = ext

    entry = funcs.get("main") or first_func
    if entry is None:
        return {"mode": "none", "func_name": None, "params": []}

    fname = entry.decl.name
    fdecl = entry.decl.type
    params_ast = fdecl.args.params if (fdecl.args and fdecl.args.params) else []

    # void単独の場合は引数なし
    if len(params_ast) == 1:
        p0 = params_ast[0]
        if isinstance(p0, c_ast.Typename) or (
            isinstance(p0, c_ast.Decl) and p0.name is None and _extract_decl_type_str(p0) == "void"
        ):
            return {"mode": "none", "func_name": fname, "params": []}

    named_params = [p for p in params_ast if isinstance(p, c_ast.Decl) and p.name]
    if not named_params:
        return {"mode": "none", "func_name": fname, "params": []}

    # main(int argc, char *argv[]) 形式の判定
    if fname == "main" and len(named_params) >= 2:
        t0 = _extract_decl_type_str(named_params[0])
        t1 = _extract_decl_type_str(named_params[1])
        if "int" in t0 and "char" in t1:
            return {
                "mode": "cli",
                "func_name": "main",
                "argc_name": named_params[0].name,
                "argv_name": named_params[1].name,
                "params": [
                    {"name": named_params[0].name, "type": t0},
                    {"name": named_params[1].name, "type": t1},
                ],
            }

    # 通常のパラメータ付きエントリ関数（int/float/double引数など）
    params_info = []
    for p in named_params:
        params_info.append({
            "name": p.name,
            "type": _extract_decl_type_str(p),
        })
    return {
        "mode": "params",
        "func_name": fname,
        "params": params_info,
    }


def _extract_scanf_specifiers(fmt_node):
    if isinstance(fmt_node, c_ast.Constant) and fmt_node.type == 'string':
        fmt_str = fmt_node.value.strip('"')
        return re.findall(r'%[*]?[0-9]*(?:hh|h|ll|l|L)?[diuoxXfFeEgGaAcsp]', fmt_str)
    return []


class EventRecorder(c_ast.NodeVisitor):
    def __init__(self, stdin_tokens=None, stop_on_missing_input=True):
        self.generator = c_generator.CGenerator()
        self.events = []
        self.all_variables = set()
        self.functions = {}
        self.scope_stack = []
        self.instance_stack = ["main"]
        self.global_call_id = 0
        self.is_running = False
        self.last_return_value = 0
        self.has_return_expr = False
        self.return_triggered = False
        self.break_triggered = False
        self.continue_triggered = False
        self.current_line = None
        self.enums = {}
        self.max_loop_iterations = 10000
        self._stdin_tokens = list(stdin_tokens) if stdin_tokens is not None else []
        self._stdin_idx = 0
        self.stop_on_missing_input = stop_on_missing_input
        self.argv_values = []
        self.argv_var_name = None

    def get_current_inst(self):
        return self.instance_stack[-1]

    def visit(self, node):
        if node.coord:
            self.current_line = node.coord.line
        return super().visit(node)

    def record(self, etype, src=None, tgt=None, val=None, owner=None, lbl="main",
               var_inst_id=None, extra=None):
        if not self.is_running:
            return
        dv = "struct" if isinstance(val, dict) else (
            f'"{val}"' if isinstance(val, str) and not any(c in val for c in '@ ') else val
        )
        curr_src = src if src else self.get_current_inst()
        ev = {
            'seq': len(self.events),
            'line': self.current_line,
            'type': etype,
            'src': str(curr_src),
            'tgt': str(tgt) if tgt else None,
            'val': dv,
            'owner': str(owner if owner else curr_src),
            'lbl': str(lbl),
            'var_inst_id': var_inst_id,
        }
        if extra:
            ev.update(extra)
        self.events.append(ev)

    def _get_base_var(self, node):
        curr = node
        while isinstance(curr, (c_ast.ArrayRef, c_ast.StructRef)):
            if isinstance(curr, c_ast.ArrayRef):
                curr = curr.name
            elif isinstance(curr, c_ast.StructRef):
                curr = curr.name
        if isinstance(curr, c_ast.ID):
            return curr.name
        return self.generator.visit(node)

    def _update_memory(self, target_path, val, etype='assign', record_event=True):
        base = target_path.split('[')[0].split('.')[0]
        curr_inst = self.get_current_inst()

        target_var_inst_id = None
        for scope in reversed(self.scope_stack):
            if base in scope:
                scope[base] = val
                target_var_inst_id = scope.get(f"__id_{base}__")
                break
        self.all_variables.add(base)
        if record_event:
            self.record(etype, curr_inst, base, val, curr_inst, var_inst_id=target_var_inst_id)

    def _evaluate(self, node, draw_get=False):
        if node is None:
            return None
        if isinstance(node, c_ast.Constant):
            if node.type == 'int':
                return int(node.value, 0)
            if node.type in ['double', 'float']:
                return float(node.value.rstrip('fFlL'))
            return node.value.strip('"').strip("'")

        if isinstance(node, c_ast.ID):
            val = 0
            found = False
            var_inst_id = None
            for scope in reversed(self.scope_stack):
                if node.name in scope:
                    val = scope[node.name]
                    var_inst_id = scope.get(f"__id_{node.name}__")
                    found = True
                    break

            # マクロ定数は独立した変数としては図示せず、置換後の定数として扱う
            if not found and node.name in self.enums:
                return self.enums[node.name]

            if draw_get and found and var_inst_id:
                self.record('get', self.get_current_inst(), node.name, val, self.get_current_inst(), var_inst_id=var_inst_id)
            return val

        if isinstance(node, c_ast.ArrayRef):
            base_var = self._get_base_var(node)
            # argv[i] の参照サポート
            if self.argv_var_name and base_var == self.argv_var_name:
                idx = int(self._evaluate(node.subscript, draw_get=draw_get))
                if 0 <= idx < len(self.argv_values):
                    return self.argv_values[idx]
                return "0"
            val = 0
            for scope in reversed(self.scope_stack):
                if base_var in scope:
                    val = scope[base_var]
                    var_inst_id = scope.get(f"__id_{base_var}__")
                    if draw_get and var_inst_id:
                        self.record('get', self.get_current_inst(), base_var, val, self.get_current_inst(), var_inst_id=var_inst_id)
                    break
            return val

        if isinstance(node, c_ast.StructRef):
            base_var = self._get_base_var(node)
            val = 0
            for scope in reversed(self.scope_stack):
                if base_var in scope:
                    val = scope[base_var]
                    var_inst_id = scope.get(f"__id_{base_var}__")
                    if draw_get and var_inst_id:
                        self.record('get', self.get_current_inst(), base_var, val, self.get_current_inst(), var_inst_id=var_inst_id)
                    break
            return val

        if isinstance(node, c_ast.UnaryOp):
            op = node.op
            if op in ('++', '--', 'p++', 'p--'):
                return self.visit_UnaryOp(node)
            v = self._evaluate(node.expr, draw_get=draw_get)
            if op == '-':
                return -v
            if op == '+':
                return +v
            if op == '!':
                return 0 if v else 1
            if op == '~':
                return ~int(v)
            return v

        if isinstance(node, c_ast.BinaryOp):
            if node.op in ('&&', '||'):
                l = self._evaluate(node.left, draw_get=draw_get)
                if node.op == '&&' and not l:
                    return 0
                if node.op == '||' and l:
                    return 1
                return 1 if self._evaluate(node.right, draw_get=draw_get) else 0
            l = self._evaluate(node.left, draw_get=draw_get)
            r = self._evaluate(node.right, draw_get=draw_get)
            if node.op == '+':
                return l + r
            if node.op == '-':
                return l - r
            if node.op == '*':
                return l * r
            if node.op == '/':
                if r == 0:
                    return 0
                if isinstance(l, float) or isinstance(r, float):
                    return l / r
                q = abs(l) // abs(r)
                return q if (l < 0) == (r < 0) else -q
            if node.op == '%':
                return l % r if r != 0 else 0
            if node.op == '<<':
                return int(l) << int(r)
            if node.op == '>>':
                return int(l) >> int(r)
            if node.op == '&':
                return int(l) & int(r)
            if node.op == '^':
                return int(l) ^ int(r)
            if node.op == '|':
                return int(l) | int(r)
            ops = {'==': l == r, '!=': l != r, '<': l < r, '>': l > r, '<=': l <= r, '>=': l >= r}
            if node.op in ops:
                return 1 if ops[node.op] else 0
            return 0

        if isinstance(node, c_ast.Cast):
            return self._evaluate(node.expr, draw_get=draw_get)
        if isinstance(node, c_ast.TernaryOp):
            c = self._evaluate(node.cond, draw_get=draw_get)
            return self._evaluate(node.iftrue if c else node.iffalse, draw_get=draw_get)

        if isinstance(node, c_ast.FuncCall):
            if self.return_triggered:
                return 0
            self.last_return_value = 0
            self.has_return_expr = False
            return self.visit_FuncCall(node)

        if isinstance(node, c_ast.Assignment):
            return self.visit_Assignment(node)
        if isinstance(node, c_ast.InitList):
            return [self._evaluate(e, draw_get=draw_get) for e in node.exprs]

        val = 0
        for _, child in node.children():
            val = self._evaluate(child, draw_get=draw_get)
        return val

    def visit_UnaryOp(self, node):
        if node.op in ['++', '--', 'p++', 'p--']:
            target_var = self._get_base_var(node.expr)
            v = self._evaluate(node.expr, draw_get=True)
            nv = v + 1 if '++' in node.op else v - 1
            self._update_memory(target_var, nv, etype='compute')
            return v if node.op.startswith('p') else nv
        return self.generic_visit(node)

    def _parse_numeric_token(self, token, fmt_spec="", context="scanf"):
        s = str(token).strip()
        if not s:
            raise ScanfInputException(f"エラー: {context} の入力値が空です。数値を入力してください。")
        expects_float = any(ch in fmt_spec for ch in ('f', 'e', 'g', 'a', 'F', 'E', 'G', 'A'))
        expects_int = any(ch in fmt_spec for ch in ('d', 'i', 'u', 'o', 'x', 'X'))
        try:
            if not expects_float:
                val = int(s, 0)
                if abs(val) > sys.float_info.max:
                    raise ScanfInputException(
                        f"エラー: {context} の入力値 '{s}' が double の表現可能な範囲を超えています。"
                    )
                return val
        except ScanfInputException:
            raise
        except ValueError:
            if s.lstrip('+-').isdigit():
                raise ScanfInputException(
                    f"エラー: {context} の入力値が double の表現可能な範囲を超えています。"
                )
        try:
            val = float(s)
            if math.isinf(val) or math.isnan(val) or abs(val) > sys.float_info.max:
                raise ScanfInputException(
                    f"エラー: {context} の入力値 '{s}' が double の表現可能な範囲を超えています。"
                )
            if expects_int and not expects_float:
                raise ScanfInputException(
                    f"エラー: {context} の入力値 '{s}' は整数形式（{fmt_spec}）として解釈できません。"
                )
            return val
        except ScanfInputException:
            raise
        except ValueError:
            raise ScanfInputException(
                f"エラー: {context} の入力値 '{s}' は数値として解釈できません。"
            )

    def visit_FuncCall(self, node):
        if not self.is_running:
            return 0
        f_name = node.name.name if isinstance(node.name, c_ast.ID) else self._evaluate(node.name)

        if f_name == "scanf":
            if not node.args or len(node.args.exprs) < 2:
                return 0
            specs = _extract_scanf_specifiers(node.args.exprs[0])
            count = 0
            for idx, arg in enumerate(node.args.exprs[1:]):
                target_var = self._get_base_var(arg.expr if isinstance(arg, c_ast.UnaryOp) else arg)
                fmt_spec = specs[idx] if idx < len(specs) else "%d"
                curr_inst = self.get_current_inst()

                if self._stdin_idx >= len(self._stdin_tokens):
                    if self.stop_on_missing_input:
                        self.all_variables.add(target_var)
                        self.record(
                            'scanf_waiting', curr_inst, target_var, None, curr_inst,
                            lbl=fmt_spec,
                            extra={'prompt_index': self._stdin_idx, 'format_spec': fmt_spec}
                        )
                        raise WaitingForInputException({
                            'line': self.current_line,
                            'var_name': target_var,
                            'format_spec': fmt_spec,
                            'prompt_index': self._stdin_idx,
                            'src': curr_inst,
                        })
                    token = "0"
                else:
                    token = self._stdin_tokens[self._stdin_idx]
                    self._stdin_idx += 1

                val = self._parse_numeric_token(token, fmt_spec=fmt_spec, context="scanf")
                self.record(
                    'scanf_input', curr_inst, target_var, val, curr_inst,
                    lbl=fmt_spec,
                    extra={'prompt_index': self._stdin_idx - 1, 'format_spec': fmt_spec}
                )
                self._update_memory(target_var, val, 'assign')
                count += 1
            return count

        if f_name == "printf":
            if node.args and len(node.args.exprs) > 1:
                for arg in node.args.exprs[1:]:
                    self._evaluate(arg, draw_get=True)
            return 0

        # 実行時引数（argv）の数値変換関数サポート
        if f_name in ("atoi", "atol", "strtol"):
            if node.args and node.args.exprs:
                s = self._evaluate(node.args.exprs[0], draw_get=True)
                try:
                    return int(str(s).strip(), 0)
                except ValueError:
                    return 0
            return 0

        if f_name in ("atof", "strtod"):
            if node.args and node.args.exprs:
                s = self._evaluate(node.args.exprs[0], draw_get=True)
                try:
                    return float(str(s).strip())
                except ValueError:
                    return 0.0
            return 0.0

        if f_name in self.functions:
            caller_inst = self.get_current_inst()
            call_line = self.current_line
            args_vals = [self._evaluate(e, draw_get=True) for e in (node.args.exprs if node.args else [])]

            self.global_call_id += 1
            inst = f"{f_name}#{self.global_call_id}"

            func_node = self.functions[f_name]
            params = []
            if func_node.decl.type.args and func_node.decl.type.args.params:
                for p in func_node.decl.type.args.params:
                    if isinstance(p, c_ast.Decl) and p.name:
                        params.append(p.name)

            self.events.append({
                'seq': len(self.events),
                'line': call_line,
                'type': 'call',
                'src': caller_inst,
                'tgt': inst,
                'val': None,
                'owner': caller_inst,
                'lbl': f"{f_name}()",
                'var_inst_id': None,
            })

            l_scope = {'__inst_label__': inst}
            for p_name, p_val in zip(params, args_vals):
                l_scope[p_name] = p_val

            self.instance_stack.append(inst)
            self.scope_stack.append(l_scope)

            func_decl_line = func_node.decl.coord.line if func_node.decl.coord else call_line
            self.current_line = func_decl_line
            for p_name in params:
                if p_name:
                    var_inst_id = f"{p_name}_{clean_id(inst)}"
                    l_scope[f"__id_{p_name}__"] = var_inst_id
                    self.all_variables.add(p_name)
                    self.record('bind', inst, p_name, None, inst, var_inst_id=var_inst_id)
                    self.record('assign', inst, p_name, l_scope[p_name], inst, var_inst_id=var_inst_id)

            old_rt = self.return_triggered
            old_has_ret = self.has_return_expr
            self.return_triggered = False
            self.has_return_expr = False

            self.visit(func_node.body)
            ret_val = self.last_return_value if self.has_return_expr else None

            vars_to_destroy = [
                (n, l_scope.get(f"__id_{n}__"))
                for n in l_scope
                if n != '__inst_label__' and not n.startswith('__id_')
            ]

            for v_name, v_id in vars_to_destroy:
                self.record(
                    'destroy', inst, v_name, None, inst,
                    var_inst_id=v_id, extra={'is_main_scope': False}
                )

            self.scope_stack.pop()
            self.instance_stack.pop()
            self.return_triggered = old_rt
            self.has_return_expr = old_has_ret

            ret_lbl = str(ret_val) if ret_val is not None else ""
            self.events.append({
                'seq': len(self.events),
                'line': self.current_line,
                'type': 'func_ret',
                'src': inst,
                'tgt': caller_inst,
                'val': ret_val,
                'owner': inst,
                'lbl': ret_lbl,
                'var_inst_id': None,
            })

            self.current_line = call_line
            return ret_val if ret_val is not None else 0

        for a in (node.args.exprs if node.args else []):
            self._evaluate(a, draw_get=True)
        self.last_return_value = 0
        return 0

    def visit_Decl(self, node):
        if self.is_running:
            var_name = node.name
            if not var_name:
                return
            curr_inst = self.get_current_inst()
            is_calc = False
            if node.init:
                if isinstance(node.init, (c_ast.BinaryOp, c_ast.TernaryOp, c_ast.FuncCall)):
                    is_calc = True
                elif isinstance(node.init, c_ast.UnaryOp) and node.init.op not in ['+', '-']:
                    is_calc = True

            if var_name in self.scope_stack[-1]:
                if node.init:
                    val = self._evaluate(node.init, draw_get=True)
                    etype = 'compute' if is_calc else 'assign'
                    self._update_memory(var_name, val, etype=etype)
                return

            val = 0
            if node.init:
                val = self._evaluate(node.init, draw_get=True)

            var_inst_id = f"{var_name}_{clean_id(curr_inst)}"
            self.scope_stack[-1][var_name] = val
            self.scope_stack[-1][f"__id_{var_name}__"] = var_inst_id
            self.all_variables.add(var_name)

            self.record('bind', curr_inst, var_name, None, curr_inst, var_inst_id=var_inst_id)
            if node.init:
                etype = 'compute' if is_calc else 'assign'
                self.record(etype, curr_inst, var_name, val, curr_inst, var_inst_id=var_inst_id)

    def visit_Assignment(self, node):
        if not self.is_running or self.return_triggered:
            return

        target_var = self._get_base_var(node.lvalue)
        if node.op != '=':
            self._evaluate(node.lvalue, draw_get=True)

        val = self._evaluate(node.rvalue, draw_get=True)
        if node.op == '+=':
            val = self._evaluate(node.lvalue, draw_get=False) + val
        elif node.op == '-=':
            val = self._evaluate(node.lvalue, draw_get=False) - val
        elif node.op == '*=':
            val = self._evaluate(node.lvalue, draw_get=False) * val
        elif node.op == '/=':
            r = val
            l = self._evaluate(node.lvalue, draw_get=False)
            if r == 0:
                val = 0
            elif isinstance(l, float) or isinstance(r, float):
                val = l / r
            else:
                q = abs(l) // abs(r)
                val = q if (l < 0) == (r < 0) else -q
        elif node.op == '%=':
            val = self._evaluate(node.lvalue, draw_get=False) % val if val != 0 else 0
        elif node.op == '<<=':
            val = int(self._evaluate(node.lvalue, draw_get=False)) << int(val)
        elif node.op == '>>=':
            val = int(self._evaluate(node.lvalue, draw_get=False)) >> int(val)
        elif node.op == '&=':
            val = int(self._evaluate(node.lvalue, draw_get=False)) & int(val)
        elif node.op == '^=':
            val = int(self._evaluate(node.lvalue, draw_get=False)) ^ int(val)
        elif node.op == '|=':
            val = int(self._evaluate(node.lvalue, draw_get=False)) | int(val)
        is_calc = isinstance(node.rvalue, (c_ast.BinaryOp, c_ast.FuncCall, c_ast.TernaryOp)) or node.op != '='
        etype = 'compute' if is_calc else 'assign'
        self._update_memory(target_var, val, etype)
        return val

    def visit_If(self, node):
        curr_inst = self.get_current_inst()
        res = self._evaluate(node.cond, draw_get=True)
        cond_str = self.generator.visit(node.cond)
        self.record('if_start', curr_inst, "true" if res else "false", None, curr_inst, lbl=cond_str)
        try:
            if res:
                self.visit(node.iftrue)
            elif node.iffalse:
                if isinstance(node.iffalse, c_ast.If):
                    self._visit_else_if(node.iffalse)
                else:
                    self.record('if_else', curr_inst, None, None, curr_inst)
                    self.visit(node.iffalse)
        except WaitingForInputException:
            raise
        finally:
            if not self._is_waiting_for_input_unwind():
                self.record('if_end', curr_inst, None, None, curr_inst)

    def _is_waiting_for_input_unwind(self):
        return bool(self.events and self.events[-1].get('type') == 'scanf_waiting')

    def _visit_else_if(self, node):
        curr_inst = self.get_current_inst()
        res = self._evaluate(node.cond, draw_get=True)
        cond_str = self.generator.visit(node.cond)
        self.record('else_if', curr_inst, "true" if res else "false", None, curr_inst, lbl=cond_str)
        if res:
            self.visit(node.iftrue)
        elif node.iffalse:
            if isinstance(node.iffalse, c_ast.If):
                self._visit_else_if(node.iffalse)
            else:
                self.record('if_else', curr_inst, None, None, curr_inst)
                self.visit(node.iffalse)

    def visit_Switch(self, node):
        curr_inst = self.get_current_inst()
        cond_val = self._evaluate(node.cond, draw_get=True)
        cond_src = self.generator.visit(node.cond)
        self.record('switch_start', curr_inst, str(cond_val), None, curr_inst, lbl=cond_src)
        old_break = self.break_triggered
        self.break_triggered = False
        found_match = False

        items = node.stmt.block_items if isinstance(node.stmt, c_ast.Compound) else ([node.stmt] if node.stmt else [])
        try:
            for stmt in (items or []):
                try:
                    if isinstance(stmt, c_ast.Case):
                        case_val = self._evaluate(stmt.expr)
                        if cond_val == case_val or found_match:
                            if not found_match:
                                self.record('case_start', curr_inst, str(case_val), None, curr_inst)
                                found_match = True
                            for s in (stmt.stmts or []):
                                self.visit(s)
                                if self.return_triggered or self.break_triggered:
                                    break
                    elif isinstance(stmt, c_ast.Default):
                        if not found_match:
                            self.record('case_start', curr_inst, "default", None, curr_inst)
                            found_match = True
                            for s in (stmt.stmts or []):
                                self.visit(s)
                                if self.return_triggered or self.break_triggered:
                                    break
                    if self.return_triggered:
                        break
                except BreakException:
                    break
        finally:
            self.break_triggered = old_break
            if not self._is_waiting_for_input_unwind():
                if found_match:
                    self.record('case_end', curr_inst, None, None, curr_inst)
                self.record('switch_end', curr_inst, None, None, curr_inst)

    def visit_For(self, node):
        curr_inst = self.get_current_inst()
        if node.init:
            self.visit(node.init)
        cond = node.cond if node.cond else c_ast.Constant('int', '1')
        self.record('loop_start', curr_inst, "for", None, curr_inst, lbl=self.generator.visit(cond))

        old_break = self.break_triggered
        loop_count = 0
        try:
            while True:
                loop_count += 1
                if loop_count > self.max_loop_iterations:
                    raise InfiniteLoopException(f"エラー: 無限ループが検出されました（{node.coord.line if node.coord else '?'}行目付近のfor文）。")
                self.break_triggered = False
                self.continue_triggered = False
                if node.cond and node.cond.coord:
                    self.current_line = node.cond.coord.line
                elif node.coord:
                    self.current_line = node.coord.line
                if not self._evaluate(cond, draw_get=True):
                    break
                try:
                    self.visit(node.stmt)
                except ContinueException:
                    pass
                except BreakException:
                    break
                if self.return_triggered:
                    break

                self.break_triggered = False
                self.continue_triggered = False
                if node.next:
                    self.visit(node.next)
        finally:
            self.break_triggered = old_break
            if not self._is_waiting_for_input_unwind():
                self.record('loop_end', curr_inst, None, None, curr_inst)

    def visit_While(self, node):
        curr_inst = self.get_current_inst()
        self.record('loop_start', curr_inst, "while", None, curr_inst, lbl=self.generator.visit(node.cond))
        old_break = self.break_triggered
        loop_count = 0
        try:
            while True:
                loop_count += 1
                if loop_count > self.max_loop_iterations:
                    raise InfiniteLoopException(f"エラー: 無限ループが検出されました（{node.coord.line if node.coord else '?'}行目付近のwhile文）。")
                self.break_triggered = False
                self.continue_triggered = False
                if node.cond and node.cond.coord:
                    self.current_line = node.cond.coord.line
                elif node.coord:
                    self.current_line = node.coord.line
                if not self._evaluate(node.cond, draw_get=True):
                    break
                try:
                    self.visit(node.stmt)
                except ContinueException:
                    pass
                except BreakException:
                    break
                if self.return_triggered:
                    break
        finally:
            self.break_triggered = old_break
            if not self._is_waiting_for_input_unwind():
                self.record('loop_end', curr_inst, None, None, curr_inst)

    def visit_DoWhile(self, node):
        curr_inst = self.get_current_inst()
        self.record('loop_start', curr_inst, "do-while", None, curr_inst, lbl=self.generator.visit(node.cond))
        old_break = self.break_triggered
        loop_count = 0
        try:
            while True:
                loop_count += 1
                if loop_count > self.max_loop_iterations:
                    raise InfiniteLoopException(f"エラー: 無限ループが検出されました（{node.coord.line if node.coord else '?'}行目付近のdo-while文）。")
                self.break_triggered = False
                self.continue_triggered = False
                try:
                    self.visit(node.stmt)
                except ContinueException:
                    pass
                except BreakException:
                    break
                if self.return_triggered:
                    break

                self.break_triggered = False
                self.continue_triggered = False
                if node.cond and node.cond.coord:
                    self.current_line = node.cond.coord.line
                elif node.coord:
                    self.current_line = node.coord.line
                if not self._evaluate(node.cond, draw_get=True):
                    break
        finally:
            self.break_triggered = old_break
            if not self._is_waiting_for_input_unwind():
                self.record('loop_end', curr_inst, None, None, curr_inst)

    def visit_Break(self, node):
        self.break_triggered = True
        raise BreakException()

    def visit_Continue(self, node):
        self.continue_triggered = True
        raise ContinueException()

    def visit_Return(self, node):
        if node.expr is not None:
            val = self._evaluate(node.expr, draw_get=True)
            self.last_return_value = val
            self.has_return_expr = True
        else:
            self.last_return_value = None
            self.has_return_expr = False
        self.return_triggered = True

    def visit_BinaryOp(self, node):
        self._evaluate(node)

    def visit_TernaryOp(self, node):
        self._evaluate(node)

    def visit_FuncDef(self, node):
        self.functions[node.decl.name] = node

    def visit_Compound(self, node):
        if node.block_items:
            for item in node.block_items:
                self.visit(item)
                if self.return_triggered or self.break_triggered or self.continue_triggered:
                    break


class StaticEventRecorder(EventRecorder):
    """
    静的描画モード（完全版）用のAST走査器。
    プログラムを実際に実行せず、if/else-if/else や switch のすべての分岐ルートと
    ループ1回分の構造を1枚のシーケンス図として網羅的に記録する。
    """

    def __init__(self):
        super().__init__(stdin_tokens=[], stop_on_missing_input=False)
        self._static_active_funcs = set()

    def record(self, etype, src=None, tgt=None, val=None, owner=None, lbl="main",
               var_inst_id=None, extra=None):
        if not self.is_running:
            return
        curr_src = src if src else self.get_current_inst()
        ev = {
            'seq': len(self.events),
            'line': self.current_line,
            'type': etype,
            'src': str(curr_src),
            'tgt': str(tgt) if tgt else None,
            'val': str(val) if val is not None else None,
            'owner': str(owner if owner else curr_src),
            'lbl': str(lbl),
            'var_inst_id': var_inst_id,
        }
        if extra:
            ev.update(extra)
        self.events.append(ev)

    def _format_expr_static(self, node):
        """式ASTを簡潔な文字列へ変換する（#define数値マクロは展開後の値へ置換）"""
        if node is None:
            return ""
        if isinstance(node, c_ast.Constant):
            return node.value.rstrip('fFlL') if node.type in ('float', 'double') else node.value
        if isinstance(node, c_ast.ID):
            in_scope = any(node.name in sc for sc in self.scope_stack)
            if not in_scope and node.name in self.enums:
                return str(self.enums[node.name])
            return node.name
        raw = self.generator.visit(node)
        for mname, mval in self.enums.items():
            if not any(mname in sc for sc in self.scope_stack):
                raw = re.sub(r'\b' + re.escape(mname) + r'\b', str(mval), raw)
        return raw

    def _collect_gets_and_calls(self, node):
        """式内の変数参照（get）および関数呼出しを左から順に記録する"""
        if node is None:
            return
        if isinstance(node, c_ast.Constant):
            return
        if isinstance(node, c_ast.ID):
            for scope in reversed(self.scope_stack):
                if node.name in scope:
                    var_inst_id = scope.get(f"__id_{node.name}__")
                    if var_inst_id:
                        self.record('get', self.get_current_inst(), node.name, "値", self.get_current_inst(), var_inst_id=var_inst_id)
                    return
            return
        if isinstance(node, c_ast.ArrayRef):
            base_var = self._get_base_var(node)
            self._collect_gets_and_calls(node.subscript)
            if self.argv_var_name and base_var == self.argv_var_name:
                return
            for scope in reversed(self.scope_stack):
                if base_var in scope:
                    var_inst_id = scope.get(f"__id_{base_var}__")
                    if var_inst_id:
                        self.record('get', self.get_current_inst(), base_var, "値", self.get_current_inst(), var_inst_id=var_inst_id)
                    return
            return
        if isinstance(node, c_ast.StructRef):
            base_var = self._get_base_var(node)
            for scope in reversed(self.scope_stack):
                if base_var in scope:
                    var_inst_id = scope.get(f"__id_{base_var}__")
                    if var_inst_id:
                        self.record('get', self.get_current_inst(), base_var, "値", self.get_current_inst(), var_inst_id=var_inst_id)
                    return
            return
        if isinstance(node, c_ast.UnaryOp):
            if node.op in ('++', '--', 'p++', 'p--'):
                self.visit_UnaryOp(node)
            else:
                self._collect_gets_and_calls(node.expr)
            return
        if isinstance(node, c_ast.BinaryOp):
            self._collect_gets_and_calls(node.left)
            self._collect_gets_and_calls(node.right)
            return
        if isinstance(node, c_ast.TernaryOp):
            self._collect_gets_and_calls(node.cond)
            self._collect_gets_and_calls(node.iftrue)
            self._collect_gets_and_calls(node.iffalse)
            return
        if isinstance(node, c_ast.Cast):
            self._collect_gets_and_calls(node.expr)
            return
        if isinstance(node, c_ast.FuncCall):
            self.visit_FuncCall(node)
            return
        if isinstance(node, c_ast.Assignment):
            self.visit_Assignment(node)
            return
        if isinstance(node, c_ast.InitList):
            for e in (node.exprs or []):
                self._collect_gets_and_calls(e)
            return
        for _, child in node.children():
            self._collect_gets_and_calls(child)

    def visit_UnaryOp(self, node):
        if node.op in ('++', '--', 'p++', 'p--'):
            target_var = self._get_base_var(node.expr)
            self._collect_gets_and_calls(node.expr)
            expr_str = f"{target_var} + 1" if '++' in node.op else f"{target_var} - 1"
            self._update_memory(target_var, expr_str, etype='compute')
            return expr_str
        self._collect_gets_and_calls(node.expr)
        return None

    def visit_Decl(self, node):
        if not self.is_running or not node.name:
            return
        var_name = node.name
        curr_inst = self.get_current_inst()
        is_calc = False
        if node.init:
            if isinstance(node.init, (c_ast.BinaryOp, c_ast.TernaryOp, c_ast.FuncCall)):
                is_calc = True
            elif isinstance(node.init, c_ast.UnaryOp) and node.init.op not in ('+', '-'):
                is_calc = True

        if var_name in self.scope_stack[-1]:
            if node.init:
                self._collect_gets_and_calls(node.init)
                val_str = self._format_expr_static(node.init)
                etype = 'compute' if is_calc else 'assign'
                self._update_memory(var_name, val_str, etype=etype)
            return

        val_str = None
        if node.init:
            self._collect_gets_and_calls(node.init)
            val_str = self._format_expr_static(node.init)

        var_inst_id = f"{var_name}_{clean_id(curr_inst)}"
        self.scope_stack[-1][var_name] = val_str if val_str is not None else "値"
        self.scope_stack[-1][f"__id_{var_name}__"] = var_inst_id
        self.all_variables.add(var_name)

        self.record('bind', curr_inst, var_name, None, curr_inst, var_inst_id=var_inst_id)
        if node.init:
            etype = 'compute' if is_calc else 'assign'
            self.record(etype, curr_inst, var_name, val_str, curr_inst, var_inst_id=var_inst_id)

    def visit_Assignment(self, node):
        if not self.is_running:
            return None
        target_var = self._get_base_var(node.lvalue)
        if node.op != '=':
            self._collect_gets_and_calls(node.lvalue)

        self._collect_gets_and_calls(node.rvalue)
        rhs_str = self._format_expr_static(node.rvalue)
        if node.op == '=':
            val_str = rhs_str
        else:
            op = node.op[:-1]
            val_str = f"{target_var} {op} {rhs_str}"

        is_calc = isinstance(node.rvalue, (c_ast.BinaryOp, c_ast.FuncCall, c_ast.TernaryOp)) or node.op != '='
        etype = 'compute' if is_calc else 'assign'
        self._update_memory(target_var, val_str, etype)
        return val_str

    def visit_FuncCall(self, node):
        if not self.is_running:
            return None
        f_name = node.name.name if isinstance(node.name, c_ast.ID) else self._format_expr_static(node.name)

        if f_name == "scanf":
            if not node.args or len(node.args.exprs) < 2:
                return None
            specs = _extract_scanf_specifiers(node.args.exprs[0])
            for idx, arg in enumerate(node.args.exprs[1:]):
                target_var = self._get_base_var(arg.expr if isinstance(arg, c_ast.UnaryOp) else arg)
                fmt_spec = specs[idx] if idx < len(specs) else "%d"
                curr_inst = self.get_current_inst()
                self.record('scanf_input', curr_inst, target_var, "入力値", curr_inst, lbl=fmt_spec)
                self._update_memory(target_var, "入力値", 'assign')
            return None

        if f_name == "printf":
            if node.args and len(node.args.exprs) > 1:
                for arg in node.args.exprs[1:]:
                    self._collect_gets_and_calls(arg)
            return None

        if f_name in self.functions:
            caller_inst = self.get_current_inst()
            call_line = self.current_line
            arg_exprs = node.args.exprs if node.args else []
            for e in arg_exprs:
                self._collect_gets_and_calls(e)
            arg_strs = [self._format_expr_static(e) for e in arg_exprs]

            self.global_call_id += 1
            inst = f"{f_name}#{self.global_call_id}"

            self.events.append({
                'seq': len(self.events),
                'line': call_line,
                'type': 'call',
                'src': caller_inst,
                'tgt': inst,
                'val': None,
                'owner': caller_inst,
                'lbl': f"{f_name}()",
                'var_inst_id': None,
            })

            # 静的走査での無限再帰を防止
            if f_name in self._static_active_funcs:
                self.events.append({
                    'seq': len(self.events),
                    'line': call_line,
                    'type': 'func_ret',
                    'src': inst,
                    'tgt': caller_inst,
                    'val': "戻り値",
                    'owner': inst,
                    'lbl': "戻り値",
                    'var_inst_id': None,
                })
                return f"{f_name}()"

            func_node = self.functions[f_name]
            params = []
            if func_node.decl.type.args and func_node.decl.type.args.params:
                for p in func_node.decl.type.args.params:
                    if isinstance(p, c_ast.Decl) and p.name:
                        params.append(p.name)

            l_scope = {'__inst_label__': inst}
            for idx, p_name in enumerate(params):
                l_scope[p_name] = arg_strs[idx] if idx < len(arg_strs) else "引数"

            self._static_active_funcs.add(f_name)
            self.instance_stack.append(inst)
            self.scope_stack.append(l_scope)

            func_decl_line = func_node.decl.coord.line if func_node.decl.coord else call_line
            self.current_line = func_decl_line
            for p_name in params:
                var_inst_id = f"{p_name}_{clean_id(inst)}"
                l_scope[f"__id_{p_name}__"] = var_inst_id
                self.all_variables.add(p_name)
                self.record('bind', inst, p_name, None, inst, var_inst_id=var_inst_id)
                self.record('assign', inst, p_name, l_scope[p_name], inst, var_inst_id=var_inst_id)

            old_has_ret = self.has_return_expr
            old_ret_val = self.last_return_value
            self.has_return_expr = False
            self.last_return_value = None

            self.visit(func_node.body)
            ret_val = self.last_return_value if self.has_return_expr else None

            vars_to_destroy = [
                (n, l_scope.get(f"__id_{n}__"))
                for n in l_scope
                if n != '__inst_label__' and not n.startswith('__id_')
            ]
            for v_name, v_id in vars_to_destroy:
                self.record(
                    'destroy', inst, v_name, None, inst,
                    var_inst_id=v_id, extra={'is_main_scope': False}
                )

            self.scope_stack.pop()
            self.instance_stack.pop()
            self._static_active_funcs.discard(f_name)
            self.has_return_expr = old_has_ret
            self.last_return_value = old_ret_val

            ret_lbl = str(ret_val) if ret_val is not None else ""
            self.events.append({
                'seq': len(self.events),
                'line': self.current_line,
                'type': 'func_ret',
                'src': inst,
                'tgt': caller_inst,
                'val': ret_val,
                'owner': inst,
                'lbl': ret_lbl,
                'var_inst_id': None,
            })

            self.current_line = call_line
            return ret_lbl

        for a in (node.args.exprs if node.args else []):
            self._collect_gets_and_calls(a)
        return None

    def visit_If(self, node):
        curr_inst = self.get_current_inst()
        self._collect_gets_and_calls(node.cond)
        cond_str = self._format_expr_static(node.cond)
        self.record('if_start', curr_inst, "static", None, curr_inst, lbl=cond_str)
        # 静的モード：真ルート・偽（else-if / else）ルートの両方すべてを走査
        if node.iftrue:
            self.visit(node.iftrue)
        if node.iffalse:
            if isinstance(node.iffalse, c_ast.If):
                self._visit_else_if_static(node.iffalse)
            else:
                self.record('if_else', curr_inst, None, None, curr_inst)
                self.visit(node.iffalse)
        self.record('if_end', curr_inst, None, None, curr_inst)

    def _visit_else_if_static(self, node):
        curr_inst = self.get_current_inst()
        cond_str = self._format_expr_static(node.cond)
        self.record('else_if', curr_inst, "static", None, curr_inst, lbl=cond_str)
        self._collect_gets_and_calls(node.cond)
        if node.iftrue:
            self.visit(node.iftrue)
        if node.iffalse:
            if isinstance(node.iffalse, c_ast.If):
                self._visit_else_if_static(node.iffalse)
            else:
                self.record('if_else', curr_inst, None, None, curr_inst)
                self.visit(node.iffalse)

    def visit_Switch(self, node):
        curr_inst = self.get_current_inst()
        self._collect_gets_and_calls(node.cond)
        cond_src = self._format_expr_static(node.cond)
        self.record('switch_start', curr_inst, "static", None, curr_inst, lbl=cond_src)

        items = node.stmt.block_items if isinstance(node.stmt, c_ast.Compound) else ([node.stmt] if node.stmt else [])
        for stmt in (items or []):
            if isinstance(stmt, c_ast.Case):
                case_lbl = self._format_expr_static(stmt.expr)
                self.record('case_start', curr_inst, case_lbl, None, curr_inst)
                for s in (stmt.stmts or []):
                    self.visit(s)
                self.record('case_end', curr_inst, None, None, curr_inst)
            elif isinstance(stmt, c_ast.Default):
                self.record('case_start', curr_inst, "default", None, curr_inst)
                for s in (stmt.stmts or []):
                    self.visit(s)
                self.record('case_end', curr_inst, None, None, curr_inst)

        self.record('switch_end', curr_inst, None, None, curr_inst)

    def visit_For(self, node):
        curr_inst = self.get_current_inst()
        if node.init:
            self.visit(node.init)
        cond = node.cond if node.cond else c_ast.Constant('int', '1')
        self.record('loop_start', curr_inst, "for", None, curr_inst, lbl=self._format_expr_static(cond))
        if node.cond:
            self._collect_gets_and_calls(node.cond)
        if node.stmt:
            self.visit(node.stmt)
        if node.next:
            self.visit(node.next)
        self.record('loop_end', curr_inst, None, None, curr_inst)

    def visit_While(self, node):
        curr_inst = self.get_current_inst()
        self.record('loop_start', curr_inst, "while", None, curr_inst, lbl=self._format_expr_static(node.cond))
        if node.cond:
            self._collect_gets_and_calls(node.cond)
        if node.stmt:
            self.visit(node.stmt)
        self.record('loop_end', curr_inst, None, None, curr_inst)

    def visit_DoWhile(self, node):
        curr_inst = self.get_current_inst()
        self.record('loop_start', curr_inst, "do-while", None, curr_inst, lbl=self._format_expr_static(node.cond))
        if node.stmt:
            self.visit(node.stmt)
        if node.cond:
            self._collect_gets_and_calls(node.cond)
        self.record('loop_end', curr_inst, None, None, curr_inst)

    def visit_Break(self, node):
        pass

    def visit_Continue(self, node):
        pass

    def visit_Return(self, node):
        if node.expr is not None:
            self._collect_gets_and_calls(node.expr)
            self.last_return_value = self._format_expr_static(node.expr)
            self.has_return_expr = True

    def visit_BinaryOp(self, node):
        self._collect_gets_and_calls(node)

    def visit_TernaryOp(self, node):
        self._collect_gets_and_calls(node)

    def visit_Compound(self, node):
        if node.block_items:
            for item in node.block_items:
                self.visit(item)


def assign_slots_and_blocks(events):
    """
    全イベントに共通の縦方向タイムスロット番号を割り当て、
    制御構造ブロックの開始・終了スロットと区切り位置（else / else-if）を事前確定する。
    """
    slot = 0.0
    blocks = []
    block_stack = []
    next_block_id = 0

    for idx, ev in enumerate(events):
        etype = ev.get('type')

        if etype in ('if_start', 'switch_start', 'case_start', 'loop_start'):
            kind = ev.get('tgt') if etype == 'loop_start' else etype.replace('_start', '')
            lbl = ev.get('tgt') if etype == 'case_start' else ev.get('lbl', '')
            blk = {
                'id': next_block_id,
                'kind': kind,
                'label': str(lbl),
                'depth': len(block_stack),
                'start_event_idx': idx,
                'end_event_idx': None,
                'start_slot': slot,
                'end_slot': None,
                'dividers': [],
                'closed': False,
            }
            next_block_id += 1
            blocks.append(blk)
            block_stack.append(blk)
            ev['slot_start'] = slot
            ev['slot_end'] = slot
            ev['block_id'] = blk['id']
            slot += 1.65

        elif etype in ('else_if', 'if_else'):
            if block_stack:
                top = block_stack[-1]
                # 直前の区画に中身がなくても最小の余白を確保
                min_y = (top['dividers'][-1]['slot'] + 1.55) if top['dividers'] else (top['start_slot'] + 1.8)
                if slot < min_y:
                    slot = min_y
                div_lbl = f"else-if: {ev.get('lbl', '')}" if etype == 'else_if' else "else"
                top['dividers'].append({
                    'event_idx': idx,
                    'slot': slot,
                    'label': div_lbl,
                })
                ev['block_id'] = top['id']
            ev['slot_start'] = slot
            ev['slot_end'] = slot
            slot += 1.55

        elif etype in ('if_end', 'case_end', 'switch_end', 'loop_end'):
            if block_stack:
                top = block_stack.pop()
                min_y = (top['dividers'][-1]['slot'] + 1.45) if top['dividers'] else (top['start_slot'] + 1.9)
                if slot < min_y:
                    slot = min_y
                top['end_slot'] = slot + 0.55
                top['end_event_idx'] = idx
                top['closed'] = True
                ev['block_id'] = top['id']
                slot = top['end_slot'] + 0.65
            ev['slot_start'] = slot
            ev['slot_end'] = slot

        elif etype in ('bind', 'assign', 'compute', 'get', 'scanf_input'):
            ev['slot_start'] = slot
            ev['slot_end'] = slot + 1.0
            slot += 2.35

        elif etype == 'scanf_waiting':
            ev['slot_start'] = slot
            ev['slot_end'] = slot + 0.8
            slot += 1.6

        elif etype in ('call', 'func_ret'):
            ev['slot_start'] = slot
            ev['slot_end'] = slot
            slot += 1.2

        elif etype == 'destroy':
            ev['slot_start'] = slot
            ev['slot_end'] = slot
            slot += 0.9

        elif etype == 'main_end':
            ev['slot_start'] = slot
            ev['slot_end'] = slot
            slot += 0.5

        else:
            ev['slot_start'] = slot
            ev['slot_end'] = slot

    # scanf待ち等で未終了のブロックがあれば、現在の終端までを仮サイズとして閉じる（closed=False）
    while block_stack:
        top = block_stack.pop()
        min_y = (top['dividers'][-1]['slot'] + 0.9) if top['dividers'] else (top['start_slot'] + 1.5)
        if slot < min_y:
            slot = min_y
        top['end_slot'] = slot + 0.35
        top['end_event_idx'] = len(events)
        top['closed'] = False
        slot = top['end_slot'] + 0.35

    total_slots = max(slot + 0.5, 2.0)
    return blocks, total_slots


def build_variable_metadata(target_vars, events):
    """
    各対象変数について、表示すべきアクタ（呼出経路順）と
    変数インスタンス（ローカル変数は左、main変数は右）を算出する。
    """
    var_meta = {}
    for target_var in target_vars:
        active_actor_ids = set()
        for ev in events:
            if ev.get('tgt') == target_var and ev.get('type') in (
                'bind', 'assign', 'compute', 'get', 'destroy', 'scanf_input', 'scanf_waiting'
            ):
                src = ev.get('src')
                if src:
                    active_actor_ids.add(src)

        related_actors = set(active_actor_ids)
        changed = True
        while changed:
            changed = False
            for ev in events:
                if ev.get('type') == 'call':
                    caller = ev.get('src')
                    callee = ev.get('tgt')
                    if callee in related_actors and caller not in related_actors:
                        related_actors.add(caller)
                        changed = True

        valid_actors = ["main"]
        has_scanf = any(
            ev.get('type') in ('scanf_input', 'scanf_waiting') and ev.get('tgt') == target_var
            for ev in events
        )
        if has_scanf:
            valid_actors.append("user")

        for ev in events:
            s = ev.get('src')
            if s and s in related_actors and s not in valid_actors:
                valid_actors.append(s)

        actors_info = []
        for act in valid_actors:
            actors_info.append({
                'id': act,
                'clean_id': clean_id(act),
                'display_name': act.split('#')[0],
                'is_main': act == 'main',
                'is_user': act == 'user',
            })

        # 変数インスタンスを収集し、逆順配置（ローカル変数を左、main変数を右）
        var_instances = []
        inst_details = {}
        for idx, ev in enumerate(events):
            if ev.get('tgt') == target_var and ev.get('var_inst_id'):
                v_id = ev['var_inst_id']
                if v_id not in inst_details:
                    var_instances.append(v_id)
                    owner = ev.get('owner', 'main')
                    inst_details[v_id] = {
                        'id': v_id,
                        'clean_id': clean_id(v_id),
                        'name': target_var,
                        'owner': owner,
                        'is_main_scope': owner == 'main',
                        'bind_event_idx': idx if ev.get('type') == 'bind' else None,
                        'destroy_event_idx': None,
                    }
                if ev.get('type') == 'bind' and inst_details[v_id]['bind_event_idx'] is None:
                    inst_details[v_id]['bind_event_idx'] = idx
                elif ev.get('type') == 'destroy':
                    inst_details[v_id]['destroy_event_idx'] = idx

        # scanf_waiting 等でまだ bind されていない場合のフォールバック
        if not var_instances:
            fallback_id = f"{target_var}_main"
            var_instances.append(fallback_id)
            inst_details[fallback_id] = {
                'id': fallback_id,
                'clean_id': clean_id(fallback_id),
                'name': target_var,
                'owner': 'main',
                'is_main_scope': True,
                'bind_event_idx': None,
                'destroy_event_idx': None,
            }

        ordered_instances = [inst_details[v_id] for v_id in reversed(var_instances)]

        var_meta[target_var] = {
            'name': target_var,
            'actors': actors_info,
            'related_actors': sorted(list(related_actors)),
            'instances': ordered_instances,
        }
    return var_meta


def build_execution_steps(events, macro_usages_by_line, pending_input=None):
    """
    実行順のステップ一覧を構築する。
    - scanf入力待ちで停止している場合、最終ステップを phase='scanf_waiting' としてマークする。
    """
    if not events:
        return []

    structural_end_types = {'if_end', 'case_end', 'switch_end', 'loop_end', 'main_end'}
    raw_steps = []

    for idx, ev in enumerate(events):
        etype = ev.get('type')
        line = ev.get('line')

        if etype == 'scanf_waiting':
            raw_steps.append({
                'line': line,
                'start_event_idx': idx,
                'end_event_idx': idx + 1,
                'is_waiting_input': True,
            })
            continue

        if etype in structural_end_types or line is None:
            if raw_steps and not raw_steps[-1].get('is_waiting_input'):
                raw_steps[-1]['end_event_idx'] = idx + 1
            continue

        if (
            not raw_steps
            or raw_steps[-1]['line'] != line
            or raw_steps[-1].get('is_waiting_input')
        ):
            raw_steps.append({
                'line': line,
                'start_event_idx': idx,
                'end_event_idx': idx + 1,
                'is_waiting_input': False,
            })
        else:
            raw_steps[-1]['end_event_idx'] = idx + 1

    steps_output = []
    for st in raw_steps:
        is_wait = bool(st.get('is_waiting_input'))
        steps_output.append({
            'step': len(steps_output) + 1,
            'line': st['line'],
            'phase': 'scanf_waiting' if is_wait else 'exec',
            'start_event_idx': st['start_event_idx'],
            'end_event_idx': st['end_event_idx'],
            'is_waiting_input': is_wait,
            'pending_input': pending_input if is_wait else None,
        })

    return steps_output


def inspect_c_code(c_source):
    """
    実行前チェック：構文・対象型・実行時引数仕様・マクロ定義一覧を返す。
    """
    try:
        code, macro_defs, macro_meta_list, macro_usages_by_line = preprocess_browser(c_source)
        parser = c_parser.CParser()
        try:
            ast = parser.parse(code)
        except Exception as parse_err:
            return json.dumps({
                'status': 'error',
                'message': f"構文解析エラー (pycparser):\n{str(parse_err)}"
            }, ensure_ascii=False)

        if not has_target_types(ast, ('int', 'float', 'double')):
            return json.dumps({
                'status': 'error',
                'message': "エラー: 対象のコードに int, float, double のいずれも含まれていません。"
            }, ensure_ascii=False)

        entry_args = detect_entry_args(ast)
        return json.dumps({
            'status': 'ok',
            'entry_args': entry_args,
            'macros': macro_meta_list,
            'macro_usages': macro_usages_by_line,
        }, ensure_ascii=False)
    except Exception as e:
        return json.dumps({
            'status': 'error',
            'message': f"事前解析エラー: {str(e)}"
        }, ensure_ascii=False)


def _parse_json_or_tokens(raw):
    if raw is None:
        return []
    if isinstance(raw, list):
        return [str(x) for x in raw]
    s = str(raw).strip()
    if not s:
        return []
    if s.startswith('['):
        try:
            parsed = json.loads(s)
            if isinstance(parsed, list):
                return [str(x) for x in parsed]
        except Exception:
            pass
    return s.split()


def analyze_c_code(c_source, stdin_input="[]", cli_args_input="[]", stop_on_missing_input=True, mode="dynamic"):
    """
    Cソースコードを解析し、JS製SVGレンダラー向けの構造化JSONを返す。
    - mode="static" : 静的描画モード（完全版・全分岐を描画、入力不要）
    - mode="dynamic": 動的描画モード（ステップ実行・実行経路のみ描画）
    """
    run_mode = "static" if str(mode).lower() == "static" else "dynamic"
    stdin_tokens = _parse_json_or_tokens(stdin_input)
    cli_args = _parse_json_or_tokens(cli_args_input)

    try:
        code, macro_defs, macro_meta_list, macro_usages_by_line = preprocess_browser(c_source)
        parser = c_parser.CParser()
        try:
            ast = parser.parse(code)
        except Exception as parse_err:
            return json.dumps({
                'status': 'error',
                'message': f"構文解析エラー (pycparser):\n{str(parse_err)}"
            }, ensure_ascii=False)

        if not has_target_types(ast, ('int', 'float', 'double')):
            return json.dumps({
                'status': 'error',
                'message': "エラー: 対象のコードに int, float, double のいずれも含まれていません。"
            }, ensure_ascii=False)

        entry_args = detect_entry_args(ast)
        if run_mode == "static":
            recorder = StaticEventRecorder()
        else:
            recorder = EventRecorder(
                stdin_tokens=stdin_tokens,
                stop_on_missing_input=bool(stop_on_missing_input),
            )
        recorder.enums.update(macro_defs)

        for ext in ast.ext:
            if isinstance(ext, c_ast.FuncDef):
                recorder.functions[ext.decl.name] = ext

        recorder.is_running = True
        total_lines = len(c_source.splitlines())
        pending_input = None
        is_complete = True

        def _setup_entry_params(func_node):
            decl_line = func_node.decl.coord.line if func_node.decl.coord else 1
            recorder.current_line = decl_line
            if entry_args['mode'] == 'cli':
                argc_name = entry_args['argc_name']
                argv_name = entry_args['argv_name']
                if run_mode == "static":
                    recorder.argv_var_name = argv_name
                    var_inst_id = f"{argc_name}_main"
                    recorder.scope_stack[0][argc_name] = "引数数"
                    recorder.scope_stack[0][f"__id_{argc_name}__"] = var_inst_id
                    recorder.scope_stack[0][argv_name] = "引数配列"
                    recorder.all_variables.add(argc_name)
                    recorder.record('bind', "main", argc_name, None, "main", var_inst_id=var_inst_id)
                    recorder.record('assign', "main", argc_name, "引数数", "main", var_inst_id=var_inst_id)
                else:
                    argv_list = ["./program"] + cli_args
                    recorder.argv_values = argv_list
                    recorder.argv_var_name = argv_name
                    argc_val = len(argv_list)
                    var_inst_id = f"{argc_name}_main"
                    recorder.scope_stack[0][argc_name] = argc_val
                    recorder.scope_stack[0][f"__id_{argc_name}__"] = var_inst_id
                    recorder.scope_stack[0][argv_name] = argv_list
                    recorder.all_variables.add(argc_name)
                    recorder.record('bind', "main", argc_name, None, "main", var_inst_id=var_inst_id)
                    recorder.record('assign', "main", argc_name, argc_val, "main", var_inst_id=var_inst_id)
            elif entry_args['mode'] == 'params':
                for idx, pinfo in enumerate(entry_args['params']):
                    pname = pinfo['name']
                    ptype = pinfo['type']
                    if run_mode == "static":
                        pval = "引数"
                    else:
                        raw_val = cli_args[idx] if idx < len(cli_args) else "0"
                        fmt = "%lf" if ('float' in ptype or 'double' in ptype) else "%d"
                        pval = recorder._parse_numeric_token(raw_val, fmt_spec=fmt, context=f"実行引数 {pname}")
                    var_inst_id = f"{pname}_main"
                    recorder.scope_stack[0][pname] = pval
                    recorder.scope_stack[0][f"__id_{pname}__"] = var_inst_id
                    recorder.all_variables.add(pname)
                    recorder.record('bind', "main", pname, None, "main", var_inst_id=var_inst_id)
                    recorder.record('assign', "main", pname, pval, "main", var_inst_id=var_inst_id)

        try:
            if "main" in recorder.functions:
                recorder.instance_stack = ["main"]
                recorder.scope_stack.append({'__inst_label__': 'main'})
                _setup_entry_params(recorder.functions["main"])
                recorder.visit(recorder.functions["main"].body)
                # mainの終わりに×（destroy）はつけず、mainの生存線と同様に終端する
                recorder.current_line = total_lines
                recorder.record('main_end', "main", None, None, "main")
            else:
                first_done = False
                for func_name, func_node in recorder.functions.items():
                    recorder.instance_stack = ["main"]
                    recorder.scope_stack = [{'__inst_label__': func_name}]
                    if not first_done:
                        _setup_entry_params(func_node)
                        first_done = True
                    recorder.visit(func_node.body)
                    recorder.current_line = total_lines
                    recorder.record('main_end', "main", None, None, "main")
        except WaitingForInputException as wait_err:
            pending_input = wait_err.info
            is_complete = False

        # 対象変数を抽出（実行途中でも宣言・参照・scanf待ちの変数をすべて対象にする）
        active_vars = set([
            ev['tgt'] for ev in recorder.events
            if ev['type'] in ('assign', 'get', 'compute', 'scanf_input', 'scanf_waiting', 'bind')
            and ev.get('tgt')
        ])
        target_vars = sorted([v for v in recorder.all_variables if v in active_vars])

        blocks, total_slots = assign_slots_and_blocks(recorder.events)
        var_meta = build_variable_metadata(target_vars, recorder.events)
        if run_mode == "static":
            steps = [{
                'step': 1,
                'line': None,
                'phase': 'static',
                'start_event_idx': 0,
                'end_event_idx': len(recorder.events),
                'is_waiting_input': False,
                'pending_input': None,
            }] if recorder.events else []
        else:
            steps = build_execution_steps(recorder.events, macro_usages_by_line, pending_input=pending_input)

        return json.dumps({
            'status': 'waiting_input' if pending_input else 'success',
            'mode': run_mode,
            'is_complete': is_complete,
            'pending_input': pending_input,
            'entry_args': entry_args,
            'variables': target_vars,
            'var_meta': var_meta,
            'events': recorder.events,
            'blocks': blocks,
            'total_slots': total_slots,
            'steps': steps,
            'macros': macro_meta_list,
            'macro_usages': macro_usages_by_line,
            'consumed_stdin_count': recorder._stdin_idx,
        }, ensure_ascii=False)

    except (InfiniteLoopException, ScanfInputException) as e:
        return json.dumps({
            'status': 'error',
            'message': str(e)
        }, ensure_ascii=False)
    except Exception as e:
        return json.dumps({
            'status': 'error',
            'message': f"実行時エラー: {str(e)}"
        }, ensure_ascii=False)
