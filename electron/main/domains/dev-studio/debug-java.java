import com.sun.jdi.*;
import com.sun.jdi.connect.*;
import com.sun.jdi.event.*;
import com.sun.jdi.request.*;
import java.io.*;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;

// Local JDK bridge. Commands are fixed verbs and validated class:line pairs.
// No expression execution, getter invocation or access to the target filesystem.
final class WeaveJdi {
    private final VirtualMachine vm;
    private final EventRequestManager requests;
    private final String main;
    private final Map<String, List<Integer>> points = new LinkedHashMap<>();
    private final Set<String> verified = new LinkedHashSet<>();
    private final List<EventRequest> bindings = new ArrayList<>();
    private final BlockingQueue<String> inbox = new LinkedBlockingQueue<>();
    private ThreadReference paused;
    private EventSet suspendedEvent;
    private StepRequest stepping;
    private boolean first = true;

    WeaveJdi(VirtualMachine vm, String main) {
        this.vm = vm;
        this.main = main;
        this.requests = vm.eventRequestManager();
    }

    static String quote(String s) {
        StringBuilder out = new StringBuilder("\"");
        for (int i = 0; i < Math.min(320, s.length()); ++i) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') out.append('\\');
            out.append(c < 32 ? ' ' : c);
        }
        return out.append('"').toString();
    }

    static String preview(Value value) {
        if (value == null) return "null";
        if (value instanceof StringReference) return ((StringReference) value).value();
        if (value instanceof PrimitiveValue) return value.toString();
        if (value instanceof ArrayReference) return "[" + ((ArrayReference) value).length() + "]";
        ObjectReference ref = (ObjectReference)value;
        ReferenceType type = ref.referenceType();
        if (type.name().equals("java.math.BigDecimal")) {
            Field compact = type.fieldByName("intCompact"), scale = type.fieldByName("scale");
            if (compact != null && scale != null) {
                long amount = ((LongValue) ref.getValue(compact)).value();
                int places = ((IntegerValue) ref.getValue(scale)).value();
                if (amount != Long.MIN_VALUE) return BigDecimal.valueOf(amount, places).toString();
            }
        }
        return "<" + type.name() + ">";
    }

    // Keep debugger display previews separate from exact, typed trial values.
    // An incomplete field never silently turns into a different argument.
    private static final java.util.regex.Pattern SENSITIVE = java.util.regex.Pattern.compile(
        "password|passwd|secret|token|cookie|auth|api.?key|private.?key|credential|headers?|^env$",
        java.util.regex.Pattern.CASE_INSENSITIVE);

    static String json(String s) {
        StringBuilder out = new StringBuilder("\"");
        for (int i = 0; i < s.length(); ++i) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') out.append('\\').append(c);
            else if (c < 32 || Character.isSurrogate(c)) out.append(String.format("\\u%04x", (int)c));
            else out.append(c);
        }
        return out.append('"').toString();
    }

    static String decimal(ObjectReference ref) {
        ReferenceType type = ref.referenceType();
        Field compact = type.fieldByName("intCompact"), scale = type.fieldByName("scale");
        if (compact == null || scale == null) return null;
        long amount = ((LongValue)ref.getValue(compact)).value();
        int places = ((IntegerValue)ref.getValue(scale)).value();
        if (amount != Long.MIN_VALUE) return BigDecimal.valueOf(amount, places).toString();
        ObjectReference large = (ObjectReference)ref.getValue(type.fieldByName("intVal"));
        ReferenceType integerType = large.referenceType();
        int sign = ((IntegerValue)large.getValue(integerType.fieldByName("signum"))).value();
        ArrayReference mag = (ArrayReference)large.getValue(integerType.fieldByName("mag"));
        if (mag.length() > 32) return null;
        java.nio.ByteBuffer buffer = java.nio.ByteBuffer.allocate(mag.length() * 4);
        for (Value v : mag.getValues()) buffer.putInt(((IntegerValue)v).value());
        return new BigDecimal(new java.math.BigInteger(sign, buffer.array()), places).toString();
    }

    static String copy(Value value, int depth, int[] left) {
        if (--left[0] < 0 || depth > 3) return null;
        if (value == null) return "null";
        if (value instanceof StringReference) {
            String text = ((StringReference)value).value();
            return text.length() > 1024 ? null : json(text);
        }
        if (value instanceof LongValue) return json(Long.toString(((LongValue)value).value()));
        if (value instanceof CharValue) return json(String.valueOf(((CharValue)value).value()));
        if (value instanceof FloatValue && !Float.isFinite(((FloatValue)value).value())) return null;
        if (value instanceof DoubleValue && !Double.isFinite(((DoubleValue)value).value())) return null;
        if (value instanceof PrimitiveValue) return value.toString();
        if (value instanceof ArrayReference) {
            ArrayReference array = (ArrayReference)value;
            if (array.length() > 32) return null;
            List<String> items = new ArrayList<>();
            for (Value item : array.getValues()) {
                String v = copy(item, depth + 1, left);
                if (v == null) return null;
                items.add(v);
            }
            return "[" + String.join(",", items) + "]";
        }
        ObjectReference obj = (ObjectReference)value;
        ReferenceType type = obj.referenceType();
        String name = type.name();
        if (name.equals("java.math.BigDecimal")) {
            String v = decimal(obj);
            return v == null ? null : json(v);
        }
        if (Set.of("java.lang.Boolean", "java.lang.Byte", "java.lang.Short", "java.lang.Integer",
            "java.lang.Long", "java.lang.Float", "java.lang.Double", "java.lang.Character").contains(name)) {
            return copy(obj.getValue(type.fieldByName("value")), depth + 1, left);
        }
        if (!app(name) || name.startsWith("org.springframework.") || name.startsWith("org.hibernate.")
            || name.startsWith("jakarta.") || name.contains("$$") || name.contains("$Proxy")
            || name.contains("$HibernateProxy") || name.contains("$ByteBuddy$") || depth >= 3) return null;
        Map<String,Field> fields = new LinkedHashMap<>();
        for (Field f : type.allFields()) {
            if (f.isStatic()) continue;
            String key = f.name();
            if (fields.size() >= 16 || key.length() > 80 || key.startsWith("$") || key.startsWith("this$")
                || SENSITIVE.matcher(key).find() || Set.of("__proto__", "constructor", "prototype").contains(key)
                || fields.put(key, f) != null) return null;
        }
        if (fields.isEmpty()) return null;
        Map<Field,Value> values = obj.getValues(new ArrayList<>(fields.values()));
        List<String> entries = new ArrayList<>();
        for (Field f : fields.values()) {
            String v = copy(values.get(f), depth + 1, left);
            if (v == null) return null;
            entries.add(json(f.name()) + ":" + v);
        }
        return "{" + String.join(",", entries) + "}";
    }

    static String field(String name, String type, Value value, int[] left) {
        String data = null;
        boolean secret = SENSITIVE.matcher(name).find();
        if (!secret && name.length() <= 120 && type.length() <= 192 && left[1] > 0) {
            try { data = copy(value, 0, left); }
            catch (RuntimeException ignored) { /* Collected object or unsupported representation. */ }
        }
        if (data != null && (left[1] -= data.length()) < 0) data = null;
        return "{\"name\":" + quote(name) + ",\"type\":" + quote(type) + (data == null
            ? ",\"missing\":" + quote(secret ? "敏感参数" : "无法完整读取") : ",\"value\":" + data) + "}";
    }

    static String arguments(StackFrame frame) {
        Method method = frame.location().method();
        List<Value> values = frame.getArgumentValues();
        List<String> types = method.argumentTypeNames();
        if (values.size() > 16 || types.size() != values.size()) return null;
        List<LocalVariable> variables = null;
        try { variables = method.arguments(); } catch (AbsentInformationException ignored) {}
        int[] left = {96, 12288};
        List<String> params = new ArrayList<>();
        for (int i = 0; i < types.size(); ++i) {
            String name = variables != null && variables.size() == values.size() ? variables.get(i).name() : "arg" + i;
            params.add(field(name, types.get(i), values.get(i), left));
        }
        return "[" + String.join(",", params) + "]";
    }

    // One exact method, including declaring class loader and overload. Keep
    // the probe until a matching pause so re-entry at the same stack depth
    // after a normal OR exceptional return cannot reuse the saved snapshot.
    private BreakpointRequest entryProbe;
    private ThreadReference entryThread;
    private String entryValues;
    private int entryDepth;
    private long deadline;
    private boolean delivered;

    void forgetEntry() {
        BreakpointRequest old = entryProbe;
        entryProbe = null;
        entryThread = null;
        entryValues = null;
        delivered = false;
        if (old != null) requests.deleteEventRequest(old);
    }

    void armEntry(int index) throws Exception {
        for (StackFrame frame : paused.frames(0, Math.min(paused.frameCount(), 64))) {
            Location loc = frame.location();
            if (!app(loc.declaringType().name()) || loc.lineNumber() < 1) continue;
            if (index-- != 0) continue;
            Method method = loc.method();
            Location start = method.location();
            if (start == null || start.codeIndex() != 0L || method.isNative() || method.isSynthetic()) break;
            forgetEntry();
            entryProbe = requests.createBreakpointRequest(start);
            entryProbe.putProperty("entry", true);
            entryProbe.setSuspendPolicy(EventRequest.SUSPEND_ALL);
            deadline = System.nanoTime() + TimeUnit.MINUTES.toNanos(2);
            entryProbe.enable();
            System.out.println("{\"message\":\"已设置记录下次入口参数，等待 2 分钟内的下一次调用。\"}");
            return;
        }
        System.out.println("{\"message\":\"当前方法不支持记录入口参数。\"}");
    }

    void recordEntry(ThreadReference thread) {
        try {
            if (entryThread == null) {
                entryThread = thread;
                entryDepth = thread.frameCount();
                entryValues = arguments(thread.frame(0));
                if (entryValues == null) forgetEntry();
            } else if (thread.equals(entryThread) && thread.frameCount() <= entryDepth) {
                forgetEntry();
            }
        } catch (RuntimeException | IncompatibleThreadStateException ignored) {
            forgetEntry();
            System.out.println("{\"message\":\"无法记录本次调用的入口参数。\"}");
        }
    }

    String capture(StackFrame frame, int depth, List<String> locals) {
        try {
            Method method = frame.location().method();
            String params = arguments(frame);
            if (params == null || method.name().length() > 160 || method.declaringType().name().length() > 320
                || method.signature().length() > 320) return "null";
            boolean matches = entryValues != null && paused.equals(entryThread)
                && entryDepth == depth && entryProbe.location().method().equals(method);
            if (matches) delivered = true;
            return "{\"method\":" + quote(method.name()) + ",\"owner\":" + quote(method.declaringType().name())
                + ",\"descriptor\":" + quote(method.signature()) + ",\"thread\":" + quote(Long.toString(paused.uniqueID()))
                + ",\"params\":" + params + ",\"locals\":[" + String.join(",", locals) + "]"
                + (matches ? ",\"entry\":" + entryValues : "") + "}";
        } catch (RuntimeException ignored) { return "null"; }
    }

    static boolean app(String name) {
        return !name.startsWith("java.") && !name.startsWith("jdk.") && !name.startsWith("sun.")
            && !name.startsWith("javax.") && !name.startsWith("com.sun.");
    }

    void inspect(int index) throws Exception {
        List<String> stack = new ArrayList<>(), vars = new ArrayList<>();
        String snapshot = "null";
        int depth = paused.frameCount();
        for (StackFrame frame : paused.frames(0, Math.min(depth, 64))) {
            int frameDepth = depth--;
            Location loc = frame.location();
            String type = loc.declaringType().name();
            if (!app(type) || loc.lineNumber() < 1) continue;
            if (stack.size() == index) {
                List<String> captured = new ArrayList<>();
                int[] left = {64, 8192};
                try {
                    List<LocalVariable> locals = frame.visibleVariables();
                    for (Map.Entry<LocalVariable, Value> row : frame.getValues(locals.subList(0, Math.min(80, locals.size()))).entrySet()) {
                        LocalVariable item = row.getKey();
                        if (!item.isArgument() && captured.size() < 32)
                            captured.add(field(item.name(), item.typeName(), row.getValue(), left));
                        vars.add("{\"name\":" + quote(row.getKey().name()) + ",\"value\":" + quote(preview(row.getValue())) + "}");
                    }
                } catch (AbsentInformationException e) {
                    System.err.println("No local variable table. Recompile with javac -g.");
                }
                snapshot = capture(frame, frameDepth, captured);
            }
            String name = type.substring(type.lastIndexOf('.') + 1) + "." + loc.method().name();
            stack.add("{\"name\":" + quote(name) + ",\"path\":" + quote(type) + ",\"line\":" + loc.lineNumber() + "}");
            if (stack.size() >= 40) break;
        }
        System.out.println("{\"paused\":true,\"stack\":[" + String.join(",", stack) + "],\"variables\":["
            + String.join(",", vars) + "],\"frameIndex\":" + index + ",\"capture\":" + snapshot + "}");
    }

    void enable(EventRequest request) {
        request.setSuspendPolicy(EventRequest.SUSPEND_ALL);
        bindings.add(request);
        request.enable();
    }

    void bind(ReferenceType type) {
        // Generated Spring subclasses have no source lines of their own.
        // Keep bindings and diagnostics on the actual service implementation.
        if (!type.isPrepared() || type.name().contains("$$SpringCGLIB$$")
                || type.name().contains("$$EnhancerBySpringCGLIB$$")) return;
        String outer = type.name().split("\\$")[0];
        List<Integer> lines = points.get(outer);
        if (lines == null) return;
        if (lines.isEmpty() && first && type.name().equals(main)) {
            for (Method method : type.methodsByName("main")) {
                if (method.isStatic() && method.location() != null) {
                    BreakpointRequest start = requests.createBreakpointRequest(method.location());
                    start.addCountFilter(1);
                    enable(start);
                    return;
                }
            }
        }
        for (int line : lines) {
            try {
                List<Location> locations = type.locationsOfLine(line);
                if (locations.isEmpty()) continue;
                enable(requests.createBreakpointRequest(locations.get(0)));
                verified.add("{\"path\":" + quote(outer) + ",\"line\":" + line + "}");
            } catch (AbsentInformationException e) {
                System.err.println("Missing source line information: " + type.name());
            }
        }
    }

    void publish() { System.out.println("{\"verified\":[" + String.join(",", verified) + "]}"); }

    void configure(String text) {
        requests.deleteEventRequests(bindings);
        bindings.clear();
        points.clear();
        verified.clear();
        for (String pair : text.split(" ")) {
            if (pair.isEmpty()) continue;
            String[] values = pair.split(":");
            points.computeIfAbsent(values[0], k -> new ArrayList<>()).add(Integer.parseInt(values[1]));
        }
        if (first && points.isEmpty() && !main.isEmpty()) points.put(main, new ArrayList<>());
        for (String name : points.keySet()) {
            for (String pattern : new String[]{name, name + "$*"}) {
                ClassPrepareRequest prepare = requests.createClassPrepareRequest();
                prepare.addClassFilter(pattern);
                enable(prepare);
            }
            for (ReferenceType type : vm.classesByName(name)) {
                bind(type);
                for (ReferenceType inner : type.nestedTypes()) bind(inner);
            }
        }
        publish();
    }

    void clearStep() {
        if (stepping != null) {
            requests.deleteEventRequest(stepping);
            stepping = null;
        }
    }

    void command(String input) throws Exception {
        if (input.startsWith("points ")) {
            configure(input.substring(7));
        } else if (input.startsWith("capture-entry ")) {
            if (paused != null) {
                try { armEntry(Integer.parseInt(input.substring(14))); }
                catch (RuntimeException | IncompatibleThreadStateException ex) {
                    System.out.println("{\"message\":\"入口采集不可用，请重新选择暂停的栈帧。\"}");
                }
            }
        } else if (paused == null && input.equals("pause")) {
            vm.suspend();
            for (ThreadReference thread : vm.allThreads()) {
                // A request handler may currently be blocked inside Thread.sleep
                // or another JDK call, with a useful user frame underneath it.
                if (thread.isSuspended() && thread.frameCount() > 0 &&
                    thread.frames(0, Math.min(64, thread.frameCount())).stream().anyMatch(frame ->
                        frame.location().lineNumber() > 0 && app(frame.location().declaringType().name()))) {
                    clearStep();
                    paused = thread;
                    inspect(0);
                    return;
                }
            }
            vm.resume();
            System.err.println("No active application frame. Pause again inside application code.");
        } else if (paused != null && input.startsWith("frame ")) {
            inspect(Integer.parseInt(input.substring(6)));
        } else if (paused != null && !input.equals("pause")) {
            if (!input.equals("resume")) {
                int depth = input.equals("next") ? StepRequest.STEP_OVER :
                    input.equals("out") ? StepRequest.STEP_OUT : StepRequest.STEP_INTO;
                stepping = requests.createStepRequest(paused, StepRequest.STEP_LINE, depth);
                for (String filter : new String[]{"java.*", "javax.*", "jdk.*", "sun.*", "com.sun.*"}) {
                    stepping.addClassExclusionFilter(filter);
                }
                stepping.addCountFilter(1);
                stepping.setSuspendPolicy(EventRequest.SUSPEND_ALL);
                stepping.enable();
            }
            if (delivered) forgetEntry();
            paused = null;
            if (suspendedEvent == null) vm.resume();
            else suspendedEvent.resume();
            suspendedEvent = null;
            System.out.println("{\"paused\":false}");
        }
    }

    // JDWP ClassPaths is VM metadata. Do not evaluate java.class.path,
    // run getters or inspect the target process's environment.
    void publishClasspath() {
        if (!(vm instanceof PathSearchingVirtualMachine)) return;
        try {
            PathSearchingVirtualMachine target = (PathSearchingVirtualMachine)vm;
            Path base = Path.of(target.baseDirectory());
            List<String> entries = target.classPath();
            if (!base.isAbsolute() || entries.isEmpty() || entries.size() > 1024) return;
            StringJoiner paths = new StringJoiner(",", "{\"javaClasspath\":[", "]}");
            for (String entry : entries) {
                String file = base.resolve(entry).normalize().toString();
                if (file.length() > 4096 || paths.length() + file.length() > 512 * 1024) return;
                paths.add(json(file));
            }
            System.out.println(paths);
        } catch (RuntimeException ignored) {
            // An unavailable classpath should not prevent ordinary debugging.
        }
    }

    void listen() throws Exception {
        Thread input = new Thread(() -> {
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) inbox.add(line);
            } catch (IOException ignored) {
            } finally { inbox.add("close"); }
        });
        input.setDaemon(true);
        input.start();
        String initial = inbox.take();
        if (initial.equals("close")) return;
        publishClasspath();
        command(initial);
        for (;;) {
            if (entryProbe != null && System.nanoTime() - deadline >= 0) forgetEntry();
            String message = inbox.poll();
            if ("close".equals(message)) return;
            if (message != null) command(message);
            EventSet events = vm.eventQueue().remove(60);
            if (events == null) continue;
            // Probe and ordinary breakpoint may occupy the very same location.
            for (Event event : events) {
                if (entryProbe != null && event.request() == entryProbe)
                    recordEntry(((BreakpointEvent) event).thread());
            }
            for (Event event : events) {
                if (event instanceof BreakpointEvent && Boolean.TRUE.equals(event.request().getProperty("entry"))) continue;
                if (event instanceof VMDeathEvent || event instanceof VMDisconnectEvent) return;
                if (event instanceof ClassPrepareEvent) {
                    bind(((ClassPrepareEvent) event).referenceType());
                    publish();
                } else if (paused == null && (event instanceof BreakpointEvent || event instanceof StepEvent)) {
                    clearStep();
                    first = false;
                    paused = ((LocatableEvent) event).thread();
                    suspendedEvent = events;
                    inspect(0);
                }
            }
            if (events != suspendedEvent) events.resume();
        }
    }

    public static void main(String[] args) throws Exception {
        System.setOut(new PrintStream(System.out, true, "UTF-8"));
        AttachingConnector socket = Bootstrap.virtualMachineManager().attachingConnectors().stream()
            .filter(c -> c.name().equals("com.sun.jdi.SocketAttach")).findFirst().orElseThrow();
        Map<String, Connector.Argument> options = socket.defaultArguments();
        options.get("hostname").setValue("127.0.0.1");
        options.get("port").setValue(args[0]);
        options.get("timeout").setValue("6000");
        VirtualMachine vm = socket.attach(options);
        try { new WeaveJdi(vm, args[1]).listen(); }
        catch (VMDisconnectedException ignored) {}
        finally { try { vm.dispose(); } catch (VMDisconnectedException ignored) {} }
    }
}
