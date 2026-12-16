import sys
import io
import re
import json
import math
from pycparser import c_parser, c_ast, c_generator

sys.setrecursionlimit(5000)


def clean_id(s):
    return re.sub(r'\W+', '_', s)


def remove_comments(text):
    pattern = r'//.*?$|/\*.*?\*/'
    return re.sub(
        pattern,
        lambda m: re.sub(r'[^\n]', ' ', m.group(0)) if m.group(0).startswith('/*') else '',
        text,
        flags=re.S | re.M
    )


def preprocess_browser(txt):
    # 行番号が元のソースコードとズレないよう、行数を維持したまま前処理を行う
    no_comments = remove_comments(txt)

    macro_defs = {}
    processed_lines = []

    for line in no_comments.splitlines():
        m = re.match(r'^[ \t]*#[ \t]*define\s+(\w+)\s+([\d.xABCDEF]+)', line)
        if m:
            name, value = m.groups()
            try:
                v_parsed = int(value, 0) if 'x' in value else (float(value) if '.' in value else int(value))
            except ValueError:
                v_parsed = value
            macro_defs[name] = v_parsed
            if isinstance(v_parsed, float):
                processed_lines.append(f"const double {name} = {v_parsed};")
            else:
                processed_lines.append(f"const int {name} = {v_parsed};")
        elif line.strip().startswith('#'):
            processed_lines.append("")
        else:
            processed_lines.append(line)

    code = "\n".join(processed_lines)
    return code, macro_defs


def ast_to_dict(node):
    d = {"_type": node.__class__.__name__}
    if node.coord:
        d["_line"] = node.coord.line
    for a in node.attr_names:
        d[a] = getattr(node, a)
    kids = [(name, ast_to_dict(c)) for name, c in node.children()]
    if kids:
        d["_children"] = [{"_field": n, **c} for n, c in kids]
    return d


class InfiniteLoopException(Exception):
    pass

class ScanfInputException(Exception):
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


class BreakException(Exception):
    pass


class ContinueException(Exception):
    pass


class EventRecorder(c_ast.NodeVisitor):
    def __init__(self):
        self.generator = c_generator.CGenerator()
        self.events = []
        self.all_variables = set()
        self.functions = {}              # 関数名 -> node
        self.scope_stack = []
        self.instance_stack = ["main"]
        self.global_call_id = 0
        self.is_running = False          # 本番実行中フラグ
        self.last_return_value = 0
        self.has_return_expr = False
        self.return_triggered = False
        self.break_triggered = False
        self.continue_triggered = False
        self.current_line = None
        self.enums = {}
        self.max_loop_iterations = 10000  # 無限ループ判定用の最大反復回数

    def get_current_inst(self):
        return self.instance_stack[-1]

    def visit(self, node):
        if node.coord:
            self.current_line = node.coord.line
        return super().visit(node)

    def record(self, etype, src=None, tgt=None, val=None, owner=None, lbl="main", var_inst_id=None):
        if not self.is_running:
            return
        dv = "struct" if isinstance(val, dict) else (
            f'"{val}"' if isinstance(val, str) and not any(c in val for c in '@ ') else val
        )
        curr_src = src if src else self.get_current_inst()
        self.events.append({
            'seq': len(self.events),
            'line': self.current_line,
            'type': etype,
            'src': str(curr_src),
            'tgt': str(tgt) if tgt else None,
            'val': dv,
            'owner': str(owner if owner else curr_src),
            'lbl': str(lbl),
            'var_inst_id': var_inst_id
        })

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
                return int(node.value)
            if node.type in ['double', 'float']:
                return float(node.value)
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

            if draw_get and found:
                self.record('get', self.get_current_inst(), node.name, val, self.get_current_inst(), var_inst_id=var_inst_id)
            return val

        if isinstance(node, (c_ast.StructRef, c_ast.ArrayRef)):
            base_var = self._get_base_var(node)
            val = 0
            for scope in reversed(self.scope_stack):
                if base_var in scope:
                    val = scope[base_var]
                    var_inst_id = scope.get(f"__id_{base_var}__")
                    if draw_get:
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
            if op == '!':
                return 0 if v else 1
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
            return nv
        return self.generic_visit(node)

    def _read_next_stdin_token(self):
        if not hasattr(self, '_stdin_tokens'):
            raw = sys.stdin.read()
            self._stdin_tokens = raw.split()
            self._stdin_idx = 0
        if self._stdin_idx < len(self._stdin_tokens):
            val = self._stdin_tokens[self._stdin_idx]
            self._stdin_idx += 1
            return val
        return "0"

    def _parse_scanf_value(self, token):
        try:
            val = int(token)
            if abs(val) > sys.float_info.max:
                raise ScanfInputException(
                    f"エラー: scanf の入力値 '{token}' が double の表現可能な範囲（±1.7976931348623157e+308）を超えています。"
                )
            return val
        except ScanfInputException:
            raise
        except ValueError:
            if token.lstrip('+-').isdigit():
                raise ScanfInputException(
                    f"エラー: scanf の入力値が double の表現可能な範囲（±1.7976931348623157e+308）を超えています。"
                )
            try:
                val = float(token)
                if math.isinf(val) or math.isnan(val) or abs(val) > sys.float_info.max:
                    raise ScanfInputException(
                        f"エラー: scanf の入力値 '{token}' が double の表現可能な範囲（±1.7976931348623157e+308）を超えています。"
                    )
                return val
            except ScanfInputException:
                raise
            except ValueError:
                return token

    def check_extra_stdin_tokens(self):
        if not hasattr(self, '_stdin_tokens'):
            raw = sys.stdin.read()
            self._stdin_tokens = raw.split()
            self._stdin_idx = 0
        if self._stdin_idx < len(self._stdin_tokens):
            raise ScanfInputException(
                f"エラー: scanf の入力値が多すぎます（必要な入力数: {self._stdin_idx}個、入力された値: {len(self._stdin_tokens)}個）。"
            )

    def visit_FuncCall(self, node):
        if not self.is_running:
            return 0
        f_name = node.name.name if isinstance(node.name, c_ast.ID) else self._evaluate(node.name)

        if f_name == "scanf":
            if not node.args or len(node.args.exprs) < 2:
                return 0
            count = 0
            for arg in node.args.exprs[1:]:
                target_var = self._get_base_var(arg.expr if isinstance(arg, c_ast.UnaryOp) else arg)
                token = self._read_next_stdin_token()
                val = self._parse_scanf_value(token)
                curr_inst = self.get_current_inst()
                self.record('scanf_input', curr_inst, target_var, val, curr_inst)
                self._update_memory(target_var, val, 'assign')
                count += 1
            return count

        if f_name == "printf":
            if node.args and len(node.args.exprs) > 1:
                for arg in node.args.exprs[1:]:
                    self._evaluate(arg, draw_get=True)
            return 0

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
                    if isinstance(p, c_ast.Decl):
                        params.append(p.name)

            self.events.append({
                'seq': len(self.events),
                'line': call_line,
                'type': 'call',
                'src': caller_inst,
                'tgt': inst,
                'val': None,
                'lbl': f"{f_name}()"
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
                self.record('destroy', inst, v_name, None, inst, var_inst_id=v_id)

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
                'lbl': ret_lbl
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

            # ローカル変数ごとに固有の ID を割り当て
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

        # 通常代入 / 複合代入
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
        finally:
            self.record('if_end', curr_inst, None, None, curr_inst)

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

        self.break_triggered = old_break
        self.record('switch_end', curr_inst, None, None, curr_inst)

    def visit_For(self, node):
        curr_inst = self.get_current_inst()
        if node.init:
            self.visit(node.init)
        cond = node.cond if node.cond else c_ast.Constant('int', '1')
        self.record('loop_start', curr_inst, "for", None, curr_inst, lbl=self.generator.visit(cond))

        old_break = self.break_triggered
        loop_count = 0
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

        self.break_triggered = old_break
        self.record('loop_end', curr_inst, None, None, curr_inst)

    def visit_While(self, node):
        curr_inst = self.get_current_inst()
        self.record('loop_start', curr_inst, "while", None, curr_inst, lbl=self.generator.visit(node.cond))
        old_break = self.break_triggered
        loop_count = 0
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
        self.break_triggered = old_break
        self.record('loop_end', curr_inst, None, None, curr_inst)

    def visit_DoWhile(self, node):
        curr_inst = self.get_current_inst()
        self.record('loop_start', curr_inst, "do-while", None, curr_inst, lbl=self.generator.visit(node.cond))
        old_break = self.break_triggered
        loop_count = 0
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
        self.break_triggered = old_break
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


def generate_puml(target_var, events):
    puml = ["@startuml", "!pragma teoz true", "scale 1.2", "skinparam responseMessageBelowArrow true"]

    # 1. 対象変数 (target_var) を直接操作している関数を抽出
    active_actor_ids = set()
    for ev in events:
        if ev.get('tgt') == target_var and ev.get('type') in ['bind', 'assign', 'compute', 'get', 'destroy', 'scanf_input']:
            src = ev.get('src')
            if src:
                active_actor_ids.add(src)

    # 2. 対象変数を操作した関数へ到達する Call/Return 経路上のアクターのみを保持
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

    # 3. 宣言する有効アクター (main -> user -> 呼び出される順番の関数)
    valid_actors = ["main"]
    has_scanf = any(ev.get('type') == 'scanf_input' and ev.get('tgt') == target_var for ev in events)
    if has_scanf:
        valid_actors.append("user")

    for ev in events:
        s = ev.get('src')
        if s and s in related_actors and s not in valid_actors:
            valid_actors.append(s)

    # アクター宣言 (表示名は # 以降を削除)
    for act in valid_actors:
        display_name = act.split('#')[0]
        puml.append(f'actor "{display_name}" as {clean_id(act)}')

    # 4. 対象変数の各インスタンス用レーンを収集
    var_instances = []
    for ev in events:
        if ev.get('tgt') == target_var and ev.get('var_inst_id'):
            v_id = ev['var_inst_id']
            if v_id not in var_instances:
                var_instances.append(v_id)

    for v_id in reversed(var_instances):
        puml.append(f'participant "{target_var}" as {clean_id(v_id)}')

    puml.append("activate main")
    active_vars = set()

    # 同期用基準レーン（宣言済みの最も右にある変数レーン、なければ main）
    sync_lane = clean_id(var_instances[0]) if var_instances else "main"
    default_v_alias = sync_lane

    def emit_hidden_roundtrip(actor_alias):
        """他変数操作1回分（要求 -> と応答 <-- の2本分）の時間を hidden 矢印で進める"""
        if sync_lane != actor_alias:
            puml.append(f'{actor_alias} -[hidden]> {sync_lane} : ""')
            puml.append(f'{actor_alias} <[hidden]- {sync_lane} : ""')
        else:
            puml.append(f'{actor_alias} -[hidden]> {actor_alias} : ""')
            puml.append(f'{actor_alias} <[hidden]- {actor_alias} : ""')

    # 5. 時系列完全同期ループ（全イベントで同じ行数・枠構造を出力）
    open_groups = 0
    for ev in events:
        etype = ev.get('type')
        src = ev.get('src', 'main')
        tgt = ev.get('tgt')
        val = ev.get('val')
        lbl = ev.get('lbl')

        sync_src = clean_id(src) if src in valid_actors else "main"
        clean_tgt = clean_id(tgt) if tgt else ""

        # A. 関数呼び出し・復帰メッセージ
        if etype == 'call':
            if src in related_actors and tgt in related_actors:
                puml.append(f"{sync_src} -> {clean_tgt} ++ : {lbl}")
            else:
                if sync_lane != sync_src:
                    puml.append(f'{sync_src} -[hidden]> {sync_lane} : ""')
                else:
                    puml.append(f'{sync_src} -[hidden]> {sync_src} : ""')

        elif etype == 'func_ret':
            if src in related_actors and tgt in related_actors:
                ret_text = f" : {lbl}" if lbl else ""
                puml.append(f"{clean_tgt} <-- {sync_src} --{ret_text}")
            else:
                if sync_lane != sync_src:
                    puml.append(f'{sync_src} <[hidden]- {sync_lane} : ""')
                else:
                    puml.append(f'{sync_src} <[hidden]- {sync_src} : ""')

        # B. 制御構造（全図で枠の高さを揃えるため常に出力）
        elif etype == 'if_start':
            puml.append(f'group if [{lbl}]')
            open_groups += 1
        elif etype == 'else_if':
            puml.append(f'else else-if: {lbl}')
        elif etype == 'if_else':
            puml.append('else else')
        elif etype == 'if_end':
            if open_groups > 0:
                puml.append('end')
                open_groups -= 1
        elif etype == 'switch_start':
            puml.append(f'group switch [{lbl}]')
            open_groups += 1
        elif etype == 'case_start':
            puml.append(f'group case [{tgt}]')
            open_groups += 1
        elif etype == 'switch_end':
            if open_groups > 0:
                puml.append('end')
                open_groups -= 1
        elif etype == 'loop_start':
            puml.append(f'group {tgt} [{lbl}]')
            open_groups += 1
        elif etype == 'loop_end':
            if open_groups > 0:
                puml.append('end')
                open_groups -= 1

        # C. 変数操作
        elif etype == 'bind':
            if tgt == target_var:
                v_inst_id = ev.get('var_inst_id')
                v_alias = clean_id(v_inst_id) if v_inst_id else default_v_alias
                puml.append(f"{sync_src} -> {v_alias} ** : <<bind>> {tgt}")
                puml.append(f"{sync_src} <-- {v_alias} : @{target_var}")
            else:
                emit_hidden_roundtrip(sync_src)

        elif etype == 'scanf_input':
            if tgt == target_var:
                puml.append(f"{sync_src} -> user : input")
                puml.append("activate user")
                puml.append(f"{sync_src} <-- user : {val}")
                puml.append("deactivate user")
            else:
                emit_hidden_roundtrip(sync_src)

        elif etype in ['assign', 'compute']:
            if tgt == target_var:
                v_inst_id = ev.get('var_inst_id')
                v_alias = clean_id(v_inst_id) if v_inst_id else default_v_alias
                puml.append(f"{sync_src} -> {v_alias} : <<{etype}>> {tgt}={val}")
                if v_alias not in active_vars:
                    puml.append(f"activate {v_alias}")
                    active_vars.add(v_alias)
                puml.append(f"{sync_src} <-- {v_alias} : {val}")
            else:
                emit_hidden_roundtrip(sync_src)

        elif etype == 'get':
            if tgt == target_var:
                v_inst_id = ev.get('var_inst_id')
                v_alias = clean_id(v_inst_id) if v_inst_id else default_v_alias
                puml.append(f"{sync_src} -> {v_alias} : get")
                puml.append(f"{sync_src} <-- {v_alias} : {val}")
            else:
                emit_hidden_roundtrip(sync_src)

        elif etype == 'destroy':
            if tgt == target_var:
                v_inst_id = ev.get('var_inst_id')
                v_alias = clean_id(v_inst_id) if v_inst_id else default_v_alias
                if v_alias in active_vars:
                    puml.append(f"deactivate {v_alias}")
                    puml.append(f"destroy {v_alias}")
                    active_vars.remove(v_alias)

    while open_groups > 0:
        puml.append('end')
        open_groups -= 1

    puml.append("@enduml")
    return "\n".join(puml)

def build_execution_steps(events, target_vars):
    """
    アップロードされたソースコードの処理の順番（実行された行番号の順序）を記憶し、
    各ステップに対応するシーケンス図（PlantUMLコード）をあらかじめ生成する。
    """
    if not events:
        return []

    structural_end_types = {'if_end', 'switch_end', 'loop_end'}
    raw_steps = []

    for idx, ev in enumerate(events):
        etype = ev.get('type')
        line = ev.get('line')

        if etype in structural_end_types or line is None:
            if raw_steps:
                raw_steps[-1]["end_event_idx"] = idx + 1
            continue

        if not raw_steps or raw_steps[-1]["line"] != line:
            raw_steps.append({
                "line": line,
                "end_event_idx": idx + 1
            })
        else:
            raw_steps[-1]["end_event_idx"] = idx + 1

    steps_output = []
    for step_idx, st in enumerate(raw_steps):
        sub_events = events[:st["end_event_idx"]]
        step_diagrams = {}
        for var in target_vars:
            step_diagrams[var] = generate_puml(var, sub_events)
        steps_output.append({
            "step": step_idx + 1,
            "line": st["line"],
            "diagrams": step_diagrams
        })

    return steps_output

def analyze_c_code(c_source, stdin_text=""):
    old_stdin = sys.stdin
    sys.stdin = io.StringIO(stdin_text)
    try:
        code, macro_defs = preprocess_browser(c_source)
        parser = c_parser.CParser()
        try:
            ast = parser.parse(code)
        except Exception as parse_err:
            return json.dumps({
                "status": "error",
                "message": f"構文解析エラー (pycparser):\n{str(parse_err)}"
            }, ensure_ascii=False)

        if not has_target_types(ast, ('int', 'float', 'double')):
            return json.dumps({
                "status": "error",
                "message": "エラー: 対象のコードに int, float, double のいずれも含まれていません。"
            }, ensure_ascii=False)

        recorder = EventRecorder()
        recorder.enums.update(macro_defs)

        for ext in ast.ext:
            if isinstance(ext, c_ast.FuncDef):
                recorder.functions[ext.decl.name] = ext

        # シミュレーション実行
        recorder.is_running = True
        total_lines = len(c_source.splitlines())  

        if "main" in recorder.functions:
            recorder.instance_stack = ["main"]
            recorder.scope_stack.append({'__inst_label__': 'main'})
            recorder.visit(recorder.functions["main"].body)
            recorder.current_line = total_lines 
            for var in list(recorder.scope_stack[0].keys()):
                if var != '__inst_label__' and not var.startswith('__id_'):
                    v_id = recorder.scope_stack[0].get(f"__id_{var}__")
                    recorder.record('destroy', "main", var, None, "main", var_inst_id=v_id)
        else:
            for func_name, func_node in recorder.functions.items():
                recorder.instance_stack = ["main"]
                recorder.scope_stack = [{'__inst_label__': func_name}]
                recorder.visit(func_node.body)
                recorder.current_line = total_lines  # ← ② 追加（destroy を最終行に記録）
                for var in list(recorder.scope_stack[0].keys()):
                    if var != '__inst_label__' and not var.startswith('__id_'):
                        v_id = recorder.scope_stack[0].get(f"__id_{var}__")
                        recorder.record('destroy', "main", var, None, "main", var_inst_id=v_id)

        recorder.check_extra_stdin_tokens()

        active_vars = set([
            ev['tgt'] for ev in recorder.events
            if ev['type'] in ['assign', 'get', 'compute', 'scanf_input', 'bind']
        ])

        target_vars = sorted([v for v in recorder.all_variables if v in active_vars])
        diagrams = {}
        for var in target_vars:
            diagrams[var] = generate_puml(var, recorder.events)

        steps = build_execution_steps(recorder.events, target_vars)  # ← ③ 追加（ステップ図の生成）

        return json.dumps({
            "status": "success",
            "variables": target_vars,
            "diagrams": diagrams,
            "steps": steps  # ← ④ 追加（JSONに steps を含める）
        }, ensure_ascii=False)
        
    except InfiniteLoopException as e:
        return json.dumps({
            "status": "error",
            "message": str(e)
        }, ensure_ascii=False)
    except Exception as e:
        return json.dumps({
            "status": "error",
            "message": f"実行時エラー: {str(e)}"
        }, ensure_ascii=False)
    finally:
        sys.stdin = old_stdin
