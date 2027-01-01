import com.sun.source.tree.*;
import com.sun.source.util.JavacTask;
import com.sun.source.util.SourcePositions;
import com.sun.source.util.Trees;
import com.sun.source.util.TreeScanner;
import java.math.BigDecimal;
import javax.tools.*;
import java.io.*;
import java.net.URI;
import java.util.*;
import java.util.regex.Pattern;
import static java.nio.charset.StandardCharsets.UTF_8;
import static com.sun.source.tree.Tree.Kind.*;

// This helper parses one in-memory compilation unit. It never calls analyze,
// generate, project class loading or user-defined methods.
public final class TrialJava {
    private static final Pattern SENSITIVE = Pattern.compile("password|passwd|secret|token|cookie|auth|api.?key|private.?key|credential|headers?|^env$", Pattern.CASE_INSENSITIVE);
    private final CompilationUnitTree unit;
    private final SourcePositions positions;
    private final Map<String,Object> locals = new LinkedHashMap<>();
    private final Set<String> constants = new HashSet<>();
    private final List<Object> steps = new ArrayList<>();
    private boolean done, thrown, paused;
    private String result, returnType;
    private int budget = 2048;

    private TrialJava(String source) throws IOException {
        SimpleJavaFileObject file = new SimpleJavaFileObject(URI.create("string:///Trial.java"), JavaFileObject.Kind.SOURCE) {
            public CharSequence getCharContent(boolean ignoreEncodingErrors) { return source; }
        };
        JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
        DiagnosticCollector<JavaFileObject> diagnostics = new DiagnosticCollector<>();
        try (StandardJavaFileManager fm = compiler.getStandardFileManager(diagnostics, Locale.ROOT, UTF_8)) {
            JavacTask task = (JavacTask)compiler.getTask(null, fm, diagnostics, List.of("-proc:none"), null, List.of(file));
            positions = Trees.instance(task).getSourcePositions();
            unit = task.parse().iterator().next();
            for (var d : diagnostics.getDiagnostics()) {
                if (d.getKind() == Diagnostic.Kind.ERROR) throw error("Java 第 " + d.getLineNumber() + " 行语法错误，请检查源码和 JDK 版本");
            }
        }
    }

    private static IllegalArgumentException error(String message) { return new IllegalArgumentException(message); }
    private int line(Tree node) { return (int)unit.getLineMap().getLineNumber(positions.getStartPosition(unit, node)); }
    private static String kind(String type) {
        switch (type) {
            case "int": case "long": case "double": return "number";
            case "boolean": return "boolean";
            case "String": case "java.lang.String": return "string";
            default: return "";
        }
    }

    // The frame carries a JVM signature, not a source-level display label.
    // Resolve only unambiguous source names, without javac attribution or a
    // classpath. In particular, never select "the first method with this name".
    private String jvmType(Tree tree, String owner) {
        switch (tree.getKind()) {
            case ANNOTATED_TYPE: return jvmType(((AnnotatedTypeTree)tree).getUnderlyingType(), owner);
            case ARRAY_TYPE: return "[" + jvmType(((ArrayTypeTree)tree).getType(), owner);
            case PARAMETERIZED_TYPE: return jvmType(((ParameterizedTypeTree)tree).getType(), owner);
            case PRIMITIVE_TYPE:
                return Map.of("void","V","int","I","short","S","long","J","float","F",
                        "double","D","char","C","byte","B","boolean","Z").get(tree.toString());
            default:
                String name = tree.toString();
                if (!name.contains(".")) {
                    String qualified = "";
                    for (ImportTree imp : unit.getImports()) {
                        String imported = imp.getQualifiedIdentifier().toString();
                        if (!imp.isStatic() && imported.endsWith("." + name)) qualified = imported;
                    }
                    if (!qualified.isEmpty()) name = qualified;
                    else if (Set.of("String","Integer","Long","Boolean","Double","Short","Float",
                            "Byte","Character","Object","Void","Number").contains(name)) name = "java.lang." + name;
                    else {
                        String binary = (unit.getPackageName() == null ? "" : unit.getPackageName() + ".") + name;
                        for (Tree member : declaringClass(owner).getMembers()) {
                            if (member instanceof ClassTree && ((ClassTree)member).getSimpleName().contentEquals(name)) {
                                binary = owner + "$" + name;
                            }
                        }
                        name = binary;
                    }
                }
                return "L" + name.replace('.', '/') + ";";
        }
    }

    private ClassTree declaringClass(String owner) {
        String pkg = unit.getPackageName() == null ? "" : unit.getPackageName() + ".";
        if (!owner.startsWith(pkg)) throw error("Java 暂停位置与源码包名不匹配");
        List<? extends Tree> members = unit.getTypeDecls();
        ClassTree found = null;
        for (String part : owner.substring(pkg.length()).split("\\$", -1)) {
            found = null;
            for (Tree t : members) {
                if (t instanceof ClassTree && ((ClassTree)t).getSimpleName().contentEquals(part)) {
                    found = (ClassTree)t;
                    break;
                }
            }
            if (found == null) throw error("Java 暂停位置与源码类名不匹配");
            members = found.getMembers();
        }
        return found;
    }

    private MethodTree pausedMethod(String owner, String name, String descriptor, int position) {
        MethodTree selected = null;
        for (Tree member : declaringClass(owner).getMembers()) {
            if (!(member instanceof MethodTree)) continue;
            MethodTree method = (MethodTree)member;
            if (method.getBody() == null || method.getReturnType() == null || !method.getName().contentEquals(name)) continue;
            if (position < line(method) || position > unit.getLineMap().getLineNumber(positions.getEndPosition(unit, method) - 1)) continue;
            StringBuilder sig = new StringBuilder("(");
            for (VariableTree p : method.getParameters()) sig.append(jvmType(p.getType(), owner));
            sig.append(')').append(jvmType(method.getReturnType(), owner));
            if (!descriptor.contentEquals(sig)) continue;
            if (selected != null) throw error("Java 暂停位置对应多个方法");
            selected = method;
        }
        if (selected == null) throw error("Java 暂停行或方法签名与当前源码不匹配，请检查运行版本和重载");
        return selected;
    }

    private static final Object MISSING = new Object();
    private static Object readValue(Iterator<String> fields, String type) {
        String field = fields.next(), text = field.substring(1);
        char format = field.charAt(0);
        if (format == 'm') return MISSING;
        if (format == 'z') {
            if (Set.of("int","long","double","float","short","byte","boolean","char").contains(type)) throw error("基本类型不能传入 null");
            return null;
        }
        try {
            switch (type) {
                case "short": case "java.lang.Short":
                    if (format == 'n') return (int)Short.parseShort(text);
                    break;
                case "byte": case "java.lang.Byte":
                    if (format == 'n') return (int)Byte.parseByte(text);
                    break;
                case "int": case "java.lang.Integer":
                    if (format == 'n') return Integer.valueOf(text);
                    break;
                case "long": case "java.lang.Long":
                    if (format == 's') return Long.valueOf(text);
                    if (format == 'n') {
                        long number = Long.parseLong(text);
                        if (number >= -9007199254740991L && number <= 9007199254740991L) return number;
                    }
                    break;
                case "boolean": case "java.lang.Boolean":
                    if (format == 'b') return Boolean.valueOf(text);
                    break;
                case "double": case "java.lang.Double":
                    if (format == 'n' && Double.isFinite(Double.parseDouble(text))) return Double.valueOf(text);
                    break;
                case "java.math.BigDecimal":
                    if (format == 's' && text.length() <= 128) return decimal(new BigDecimal(text));
                    break;
                case "java.lang.String":
                    if (format == 's') return text;
                    break;
                default:
                    if (format == 'o') {
                        Map<String,Object> obj = new LinkedHashMap<>();
                        for (int i = Integer.parseInt(text); i > 0; i--) obj.put(fields.next(), readValue(fields, ""));
                        return obj;
                    }
                    if (format == 'a') {
                        List<Object> list = new ArrayList<>();
                        for (int i = Integer.parseInt(text); i > 0; i--) list.add(readValue(fields, ""));
                        return list;
                    }
                    if (type.isEmpty()) {
                        if (format == 's') return text;
                        if (format == 'b') return Boolean.valueOf(text);
                        if (format == 'n') {
                            if (text.contains(".") || text.contains("e") || text.contains("E")) return Double.valueOf(text);
                            try { return Integer.valueOf(text); } catch (NumberFormatException e) { return Long.valueOf(text); }
                        }
                    }
            }
        } catch (NumberFormatException e) { /* Avoid exposing the argument in diagnostics. */ }
        throw error("Java 参数类型或数值范围不正确，请检查 " + brief(type));
    }

    private static BigDecimal decimal(BigDecimal value) {
        if (value.precision() > 128 || value.scale() < -128 || value.scale() > 128) throw error("试算金额超出精度范围");
        return value;
    }

    private static String descriptorOf(String type) {
        if (type.endsWith("[]")) return "[" + descriptorOf(type.substring(0, type.length() - 2));
        return Map.of("int","I","short","S","long","J","float","F","double","D","char","C","byte","B","boolean","Z")
                .getOrDefault(type, "L" + type.replace('.', '/') + ";");
    }

    private static final class Boundary extends RuntimeException {
        final Tree node;
        Boundary(Tree node) { this.node = node; }
    }

    // The argument slots at a breakpoint may already have been reassigned.
    // Start at the paused statement, never repeat the prefix against those
    // values. A changed input invalidates observations made using that input.
    private Object pausedTrial(String name, Iterator<String> fields) {
        paused = true;
        String owner = fields.next(), descriptor = fields.next();
        int position = Integer.parseInt(fields.next());
        boolean entry = Boolean.parseBoolean(fields.next());
        MethodTree target = pausedMethod(owner, name, descriptor, position);
        int count = Integer.parseInt(fields.next());
        if (count != target.getParameters().size()) throw error("Java 暂停参数与方法签名不匹配");
        Set<String> changed = new HashSet<>();
        for (int i = 0; i < count; i++) {
            VariableTree p = target.getParameters().get(i);
            String key = p.getName().toString();
            String capturedName = fields.next(), type = fields.next();
            if (!key.equals(capturedName) && !capturedName.equals("arg" + i)) throw error("Java 参数名与暂停快照不匹配");
            if (!jvmType(p.getType(), owner).equals(descriptorOf(type))) throw error("Java 参数类型与暂停签名不匹配");
            if (SENSITIVE.matcher(key).find()) throw error("敏感参数不参与试算");
            Object original = readValue(fields, type), edited = readValue(fields, type);
            if (original == MISSING || edited == MISSING) throw error("没有可用的参数快照：" + key);
            if (!Objects.equals(original, edited)) changed.add(key);
            locals.put(key, edited);
            if (p.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.FINAL)) constants.add(key);
        }
        Map<String,Object> observed = new HashMap<>();
        for (int n = Integer.parseInt(fields.next()); n > 0; n--) {
            String key = fields.next(), type = fields.next();
            Object value = readValue(fields, type);
            if (value != MISSING && !SENSITIVE.matcher(key).find()) observed.put(key, value);
        }
        returnType = target.getReturnType().toString();
        recordStep(target, "call", name, "");
        List<? extends StatementTree> statements = target.getBody().getStatements();
        int start = entry ? 0 : -1;
        if (!entry) {
            for (int i = 0; i < statements.size(); i++) {
                if (line(statements.get(i)) != position) continue;
                if (start >= 0) throw error("同一行有多条语句，无法确定试算起点");
                start = i;
            }
            if (start < 0) throw error("请选择方法体内独立成行的条件、赋值或返回语句");
            // Only a prefix made exclusively of side-effect-free declarations
            // can safely be recomputed when its initializer uses an edited slot.
            List<? extends StatementTree> prefix = statements.subList(0, start);
            boolean pure = prefix.stream().allMatch(s -> s instanceof VariableTree && pure(((VariableTree)s).getInitializer()));
            for (StatementTree prior : prefix) bindObservation(prior, changed, observed, pure);
        }
        try {
            for (int i = start; i < statements.size() && !done; i++) statement(statements.get(i));
        } catch (Boundary stop) {
            String label = SENSITIVE.matcher(stop.node.toString()).find() ? "外部调用" : brief(stop.node);
            result = "停在调用前 · " + label;
            recordStep(stop.node, "stop", label, "未执行");
            return Map.of("steps", steps, "value", result, "stopped", true);
        }
        if (!done) throw error("所选 Java 方法未返回结果");
        return Map.of("steps", steps, "value", result, "thrown", thrown);
    }

    private static boolean pure(ExpressionTree expression) {
        if (expression instanceof LiteralTree || expression instanceof IdentifierTree) return true;
        if (expression instanceof ParenthesizedTree) return pure(((ParenthesizedTree)expression).getExpression());
        if (expression instanceof UnaryTree) return (expression.getKind() == UNARY_MINUS || expression.getKind() == LOGICAL_COMPLEMENT)
                && pure(((UnaryTree)expression).getExpression());
        if (expression instanceof BinaryTree) {
            BinaryTree binary = (BinaryTree)expression;
            return pure(binary.getLeftOperand()) && pure(binary.getRightOperand());
        }
        return false;
    }

    private void bindObservation(StatementTree prior, Set<String> changed, Map<String,Object> observed, boolean pure) {
        class References extends TreeScanner<Void,Void> {
            String invalid;
            public Void visitIdentifier(IdentifierTree ref, Void ignored) {
                if (changed.contains(ref.getName().toString())) invalid = ref.getName().toString();
                return null;
            }
        }
        References refs = new References();
        if (!changed.isEmpty()) refs.scan(prior, null);
        if (refs.invalid != null && !pure) {
            String subject = prior instanceof VariableTree ? ((VariableTree)prior).getName().toString() : "上游条件";
            throw error(refs.invalid + " 已修改，缺少新的 " + subject + "，不能复用第 " + line(prior) + " 行的结果");
        }
        if (prior instanceof VariableTree) {
            VariableTree v = (VariableTree)prior;
            String key = v.getName().toString();
            if (pure && (refs.invalid != null || !observed.containsKey(key))) {
                if (SENSITIVE.matcher(key).find()) throw error("敏感字段不参与试算");
                Object value = expr(v.getInitializer());
                locals.put(key, coerce(v.getType() == null ? "var" : v.getType().toString(), value));
                if (refs.invalid != null) changed.add(key);
            } else if (observed.containsKey(key)) locals.put(key, observed.get(key));
            if (v.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.FINAL)) constants.add(key);
        }
    }

    private Object trial(String name, List<String> args) {
        if (!args.isEmpty() && args.get(0).equals("pause")) return pausedTrial(name, args.subList(1, args.size()).iterator());
        List<Object> functions = new ArrayList<>();
        Map<String,MethodTree> methods = new LinkedHashMap<>();
        Map<MethodTree,String> owners = new LinkedHashMap<>();
        Map<String,Integer> count = new HashMap<>();
        for (Tree declaration : unit.getTypeDecls()) {
            if (!(declaration instanceof ClassTree)) continue;
            ClassTree cls = (ClassTree)declaration;
            for (Tree member : cls.getMembers()) {
                if (!(member instanceof MethodTree)) continue;
                MethodTree m = (MethodTree)member;
                if (m.getReturnType() == null || m.getBody() == null) continue;
                count.merge(m.getName().toString(), 1, Integer::sum);
                if (kind(m.getReturnType().toString()).isEmpty() || m.getParameters().size() > 16) continue;
                if (m.getParameters().stream().anyMatch(p -> kind(p.getType().toString()).isEmpty())) continue;
                owners.put(m, cls.getSimpleName().toString());
            }
        }
        for (MethodTree m : owners.keySet()) {
            String id = m.getName().toString();
            List<Object> params = new ArrayList<>();
            List<String> types = new ArrayList<>();
            for (VariableTree p : m.getParameters()) {
                String type = p.getType().toString(), k = kind(type);
                types.add(type);
                Object initial = k.equals("string") ? "" : k.equals("boolean") ? Boolean.FALSE : Integer.valueOf(0);
                params.add(Map.of("name", p.getName().toString(), "kind", k, "initial", initial));
            }
            if (count.get(id) > 1) id = owners.get(m) + "." + id + "(" + String.join(",", types) + ")";
            if (id.length() > 160) continue;
            if (methods.put(id, m) != null) throw error("Java 方法签名重复，请检查源码");
            long end = unit.getLineMap().getLineNumber(positions.getEndPosition(unit, m) - 1);
            functions.add(Map.of("name", id, "line", line(m), "endLine", end, "params", params));
            if (functions.size() > 128) throw error("单文件支持最多 128 个可试算方法");
        }
        if (functions.isEmpty()) throw error("未找到可试算的 Java 方法。参数和返回值需为 int、long、double、boolean 或 String");
        if (name.isEmpty()) return Map.of("functions", functions);
        MethodTree target = methods.get(name);
        if (target == null) throw error("此版本找不到对应的 Java 方法，请检查重载和签名");
        if (args.size() != target.getParameters().size()) throw error("Java 方法参数个数不匹配");
        for (int i = 0; i < args.size(); ++i) {
            VariableTree p = target.getParameters().get(i);
            String arg = args.get(i), text = arg.substring(1), key = p.getName().toString();
            String type = p.getType().toString();
            if (p.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.FINAL)) constants.add(key);
            if (kind(type).charAt(0) != arg.charAt(0)) throw error("参数 " + key + " 类型不匹配，应为 " + type);
            try {
                switch (type) {
                    case "int": locals.put(key, Integer.valueOf(text)); break;
                    case "long":
                        long n = Long.parseLong(text);
                        if (n < -9007199254740991L || n > 9007199254740991L) throw new NumberFormatException();
                        locals.put(key, n); break;
                    case "double": locals.put(key, Double.valueOf(text)); break;
                    case "boolean": locals.put(key, Boolean.valueOf(text)); break;
                    default: locals.put(key, text);
                }
            } catch (NumberFormatException e) { throw error("参数 " + key + " 需要有效且在界面精确范围内的 " + type); }
        }
        returnType = target.getReturnType().toString();
        recordStep(target, "call", name, "");
        statement(target.getBody());
        if (!done) throw error("所选 Java 方法没有返回结果");
        return Map.of("steps", steps, "value", result, "thrown", thrown);
    }

    private static String brief(Object value) {
        String s = String.valueOf(value);
        return s.length() <= 180 ? s : s.substring(0, 179) + "…";
    }
    private void recordStep(Tree node, String kind, Object label, Object value) {
        if (steps.size() >= 64 || locals.size() > 32) throw error("Java 试算超过 64 步或 32 个局部变量");
        Map<String,String> snapshot = new LinkedHashMap<>();
        locals.forEach((k, v) -> snapshot.put(k, SENSITIVE.matcher(k).find() ? "***" : brief(v)));
        steps.add(Map.of("kind", kind, "line", line(node), "label", brief(label), "value", brief(value), "locals", snapshot));
    }
    private void finish(Tree node, boolean fail, String label, Object value) {
        done = true;
        thrown = fail;
        result = brief(value);
        recordStep(node, fail ? "throw" : "return", label, result);
    }
    private boolean branch(ExpressionTree condition) {
        boolean choice = bool(expr(condition));
        recordStep(condition, "branch", condition, choice);
        return choice;
    }
    private static boolean bool(Object value) {
        if (value instanceof Boolean) return (Boolean)value;
        throw error("Java 条件需要布尔值");
    }
    private void assign(Tree node, String key, Object value) {
        locals.put(key, value);
        recordStep(node, "assign", key, SENSITIVE.matcher(key).find() ? "***" : value);
    }
    private void statement(StatementTree node) {
        if (node == null || done) return;
        try {
            switch (node.getKind()) {
                case BLOCK:
                    var outer = new HashSet<>(locals.keySet());
                    for (StatementTree child : ((BlockTree)node).getStatements()) {
                        statement(child);
                        if (done) break;
                    }
                    locals.keySet().retainAll(outer);
                    constants.retainAll(outer);
                    return;
                case VARIABLE:
                    VariableTree local = (VariableTree)node;
                    String key = local.getName().toString();
                    if (local.getInitializer() == null) throw error("请为变量 " + key + " 设置初值");
                    if (locals.containsKey(key)) throw error("Java 局部变量重复：" + brief(key));
                    if (local.getModifiers().getFlags().contains(javax.lang.model.element.Modifier.FINAL)) constants.add(key);
                    Object v = expr(local.getInitializer());
                    String type = local.getType() == null ? "var" : local.getType().toString();
                    assign(node, key, coerce(type, v));
                    return;
                case EXPRESSION_STATEMENT:
                    var expression = ((ExpressionStatementTree)node).getExpression();
                    if (paused && expression instanceof MethodInvocationTree) {
                        call((MethodInvocationTree)expression);
                        return;
                    }
                    if (!(expression instanceof AssignmentTree)) break;
                    AssignmentTree assignment = (AssignmentTree)expression;
                    if (!(assignment.getVariable() instanceof IdentifierTree)) break;
                    String name = assignment.getVariable().toString();
                    Object old = locals.get(name);
                    if (old == null || constants.contains(name)) throw error("仅支持给可变的局部变量赋值");
                    String expected = old instanceof Integer ? "int" : old instanceof Long ? "long" :
                            old instanceof Double ? "double" : old instanceof Boolean ? "boolean" : "String";
                    assign(node, name, coerce(expected, expr(assignment.getExpression())));
                    return;
                case IF:
                    IfTree test = (IfTree)node;
                    statement(branch(test.getCondition()) ? test.getThenStatement() : test.getElseStatement());
                    return;
                case RETURN:
                    ExpressionTree ret = ((ReturnTree)node).getExpression();
                    if (paused && ret == null) finish(node, false, "返回", "void");
                    else if (paused && (ret instanceof IdentifierTree || ret instanceof MemberSelectTree)
                            && ret.toString().matches("(?:[\\w$]+\\.)*[A-Z][A-Z0-9_]*")
                            && !locals.containsKey(ret.toString().split("\\.")[0])) {
                        // Only the symbol is known. Resolving a static field may initialize a project class.
                        finish(node, false, "返回符号", ret.toString());
                    } else {
                        Object returned = expr(ret);
                        finish(node, false, "返回", paused ? returned : coerce(returnType, returned));
                    }
                    return;
                case THROW:
                    ExpressionTree ex = ((ThrowTree)node).getExpression();
                    if (!(ex instanceof NewClassTree)) break;
                    NewClassTree cause = (NewClassTree)ex;
                    if (cause.getClassBody() != null || cause.getArguments().size() > 1 || cause.getEnclosingExpression() != null) break;
                    String message = cause.getArguments().isEmpty() ? "" : ": " + expr(cause.getArguments().get(0));
                    finish(node, true, "抛出异常", cause.getIdentifier() + message);
                    return;
                case EMPTY_STATEMENT: return;
                default: break;
            }
        } catch (ArithmeticException e) {
            finish(node, true, "抛出异常", "ArithmeticException: " + e.getMessage());
            return;
        }
        throw error("Java 第 " + line(node) + " 行不支持试算此语句：" + node.getKind());
    }

    private static Object coerce(String type, Object v) {
        if ((type.equals("BigDecimal") || type.equals("java.math.BigDecimal")) && v instanceof BigDecimal) return v;
        if (type.equals("long") && v instanceof Integer) return ((Integer)v).longValue();
        if (type.equals("double") && v instanceof Number) return ((Number)v).doubleValue();
        if (type.equals("var") || type.equals("int") && v instanceof Integer ||
                type.equals("long") && v instanceof Long || type.equals("boolean") && v instanceof Boolean ||
                kind(type).equals("string") && v instanceof String) return v;
        throw error("试算无法将表达式结果作为 " + type + " 使用");
    }
    // Interpret a small whitelist on copied scalar values only. In a
    // snapshot, the first unknown call ends the path at a visible boundary.
    private Object call(MethodInvocationTree call) {
        if (call.getMethodSelect() instanceof MemberSelectTree) {
            MemberSelectTree select = (MemberSelectTree)call.getMethodSelect();
            ExpressionTree receiver = select.getExpression();
            String name = select.getIdentifier().toString();
            var args = call.getArguments();
            ExpressionTree root = receiver;
            while (root instanceof MemberSelectTree) root = ((MemberSelectTree)root).getExpression();
            if (paused && root instanceof IdentifierTree && !locals.containsKey(root.toString())) throw new Boundary(call);
            Object obj = expr(receiver);
            if (obj instanceof String) {
                String s = (String)obj;
                if (args.isEmpty()) {
                    switch (name) {
                        case "length": return s.length();
                        case "isEmpty": return s.isEmpty();
                        case "isBlank": return s.isBlank();
                        case "trim": return s.trim();
                    }
                }
                if (name.equals("equals") && args.size() == 1) return s.equals(expr(args.get(0)));
            }
            if (obj instanceof BigDecimal) {
                BigDecimal a = (BigDecimal)obj;
                if (args.isEmpty() && name.equals("signum")) return a.signum();
                if (args.size() == 1 && Set.of("compareTo","add","subtract","multiply").contains(name)) {
                    Object b = expr(args.get(0));
                    if (!(b instanceof BigDecimal)) throw error("金额运算需要完整的 BigDecimal 数据");
                    switch (name) {
                        case "compareTo": return a.compareTo((BigDecimal)b);
                        case "add": return decimal(a.add((BigDecimal)b));
                        case "subtract": return decimal(a.subtract((BigDecimal)b));
                        case "multiply": return decimal(a.multiply((BigDecimal)b));
                    }
                }
            }
        }
        if (paused) throw new Boundary(call);
        throw error("Java 第 " + line(call) + " 行不支持试算此调用");
    }

    private Object member(MemberSelectTree ref) {
        String key = ref.getIdentifier().toString();
        if (SENSITIVE.matcher(key).find()) throw error("敏感字段不参与试算");
        String receiver = ref.getExpression().toString();
        if ((receiver.equals("BigDecimal") || receiver.equals("java.math.BigDecimal")) && !locals.containsKey(receiver)) {
            if (key.equals("ZERO")) return BigDecimal.ZERO;
            if (key.equals("ONE")) return BigDecimal.ONE;
            if (key.equals("TEN")) return BigDecimal.TEN;
        }
        Object target = expr(ref.getExpression());
        if (target instanceof Map && ((Map<?,?>)target).containsKey(key)) return ((Map<?,?>)target).get(key);
        if (target instanceof List && key.equals("length")) return ((List<?>)target).size();
        throw error("没有可读取的已采集字段 " + brief(key));
    }

    private Object expr(ExpressionTree node) {
        if (--budget < 0) throw error("Java 试算表达式过于复杂");
        if (node == null) throw error("Java 表达式缺失");
        switch (node.getKind()) {
            case NULL_LITERAL: return null;
            case INT_LITERAL: case LONG_LITERAL: case DOUBLE_LITERAL: case BOOLEAN_LITERAL: case STRING_LITERAL:
                return ((LiteralTree)node).getValue();
            case IDENTIFIER:
                String name = ((IdentifierTree)node).getName().toString();
                if (!locals.containsKey(name)) throw error("Java 第 " + line(node) + " 行" +
                        (paused ? "缺少已采集的值 " : "依赖外部变量 ") + brief(name));
                return locals.get(name);
            case PARENTHESIZED: return expr(((ParenthesizedTree)node).getExpression());
            case LOGICAL_COMPLEMENT: return !bool(expr(((UnaryTree)node).getExpression()));
            case UNARY_MINUS: return binary(MINUS, 0, expr(((UnaryTree)node).getExpression()));
            case CONDITIONAL_EXPRESSION:
                var cond = (ConditionalExpressionTree)node;
                return expr(branch(cond.getCondition()) ? cond.getTrueExpression() : cond.getFalseExpression());
            case METHOD_INVOCATION: return call((MethodInvocationTree)node);
            case ARRAY_ACCESS:
                if (paused) {
                    ArrayAccessTree access = (ArrayAccessTree)node;
                    Object values = expr(access.getExpression()), index = expr(access.getIndex());
                    if (!(values instanceof List && index instanceof Integer)) throw error("请使用已采集的数组和整数下标");
                    List<?> items = (List<?>)values;
                    int i = (Integer)index;
                    if (i < 0 || i >= items.size()) throw error("数组下标越界");
                    return items.get(i);
                }
                break;
            case MEMBER_SELECT:
                if (paused) return member((MemberSelectTree)node);
                break;
            case NEW_CLASS:
                if (paused) throw new Boundary(node);
                break;
            default:
                if (node instanceof BinaryTree) {
                    var op = (BinaryTree)node;
                    Object left = expr(op.getLeftOperand());
                    if (node.getKind() == CONDITIONAL_AND) return bool(left) && bool(expr(op.getRightOperand()));
                    if (node.getKind() == CONDITIONAL_OR) return bool(left) || bool(expr(op.getRightOperand()));
                    return binary(node.getKind(), left, expr(op.getRightOperand()));
                }
        }
        throw error("Java 第 " + line(node) + " 行不支持试算此表达式：" + node.getKind());
    }

    private static Object binary(Tree.Kind op, Object a, Object b) {
        if ((op == EQUAL_TO || op == NOT_EQUAL_TO) && (a == null || b == null)) return (a == b) == (op == EQUAL_TO);
        if (op == PLUS && (a instanceof String || b instanceof String)) {
            if (a instanceof Map || b instanceof Map || a instanceof List || b instanceof List) throw error("不调用对象的字符串转换方法");
            String value = String.valueOf(a) + b;
            if (value.length() > 4096) throw error("Java 试算字符串超过 4096 字符");
            return value;
        }
        if (a instanceof Boolean && b instanceof Boolean && (op == EQUAL_TO || op == NOT_EQUAL_TO)) {
            return a.equals(b) == (op == EQUAL_TO);
        }
        if (a instanceof BigDecimal || b instanceof BigDecimal) throw error("BigDecimal 请使用 compareTo、add、subtract 或 multiply");
        if (!(a instanceof Number && b instanceof Number)) throw error("不支持此类型的 Java 运算：" + op);
        Number x = (Number)a, y = (Number)b;
        boolean floating = a instanceof Double || b instanceof Double;
        double d = x.doubleValue(), e = y.doubleValue();
        long i = x.longValue(), j = y.longValue();
        int cmp = floating ? (d == e ? 0 : Double.compare(d, e)) : Long.compare(i, j);
        switch (op) {
            case LESS_THAN: return cmp < 0;
            case LESS_THAN_EQUAL: return cmp <= 0;
            case GREATER_THAN: return cmp > 0;
            case GREATER_THAN_EQUAL: return cmp >= 0;
            case EQUAL_TO: return cmp == 0;
            case NOT_EQUAL_TO: return cmp != 0;
        }
        if (floating) {
            double n;
            switch (op) {
                case PLUS: n = d + e; break;
                case MINUS: n = d - e; break;
                case MULTIPLY: n = d * e; break;
                case DIVIDE: n = d / e; break;
                case REMAINDER: n = d % e; break;
                default: throw error("不支持此浮点运算：" + op);
            }
            if (!Double.isFinite(n)) throw error("Java 试算暂不支持无穷大或 NaN");
            return n;
        }
        long n;
        switch (op) {
            case PLUS: n = i + j; break;
            case MINUS: n = i - j; break;
            case MULTIPLY: n = i * j; break;
            case DIVIDE: n = i / j; break;
            case REMAINDER: n = i % j; break;
            default: throw error("不支持此整数运算：" + op);
        }
        if (a instanceof Integer && b instanceof Integer) return (int)n;
        return n;
    }

    // Only scalar values, lists and maps constructed above can reach stdout.
    private static String json(Object o) {
        if (o instanceof String) {
            StringBuilder out = new StringBuilder("\"");
            for (char ch : ((String)o).toCharArray()) {
                if (ch < 32 || ch == '"' || ch == '\\' || Character.isSurrogate(ch)) out.append(String.format("\\u%04x", (int)ch));
                else out.append(ch);
            }
            return out.append('"').toString();
        }
        if (o instanceof Map) {
            StringJoiner fields = new StringJoiner(",", "{", "}");
            ((Map<?,?>)o).forEach((k, v) -> fields.add(json(k) + ":" + json(v)));
            return fields.toString();
        }
        if (o instanceof List) {
            StringJoiner items = new StringJoiner(",", "[", "]");
            ((List<?>)o).forEach(v -> items.add(json(v)));
            return items.toString();
        }
        return String.valueOf(o);
    }

    public static void main(String[] args) throws IOException {
        PrintWriter output = new PrintWriter(System.out, true, UTF_8);
        BufferedReader stdin = new BufferedReader(new InputStreamReader(System.in, UTF_8));
        for (String row; (row = stdin.readLine()) != null;) {
            try {
                List<String> parts = new ArrayList<>();
                for (String field : row.split("\t", -1)) parts.add(new String(Base64.getDecoder().decode(field), UTF_8));
                TrialJava trial = new TrialJava(parts.get(0));
                output.println(json(trial.trial(parts.get(1), parts.subList(2, parts.size()))));
            } catch (IllegalArgumentException e) {
                output.println(json(Map.of("error", brief(e.getMessage()))));
            } catch (Exception | StackOverflowError e) {
                output.println(json(Map.of("error", "Java 无法解析此方法，请检查语法或简化表达式")));
            }
        }
    }
}
