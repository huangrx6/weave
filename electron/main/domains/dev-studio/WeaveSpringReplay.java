import java.lang.invoke.MethodType;
import java.lang.reflect.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import org.springframework.beans.factory.annotation.AutowiredAnnotationBeanPostProcessor;
import org.springframework.beans.factory.support.RootBeanDefinition;
import org.springframework.context.support.GenericApplicationContext;

// Compiled in the isolated JVM only after confirmation. Never call the project's
// main method, perform component scanning or load its application properties.
public class WeaveSpringReplay {
    private final List<String> calls = new ArrayList<>();
    private final Map<String,Object> result = new LinkedHashMap<>();
    private final ClassLoader loader = WeaveSpringReplay.class.getClassLoader();
    private final Object mapper;
    private final Method read, write;
    private Map<String,String> stubs;
    private String problem;

    WeaveSpringReplay() throws Exception {
        Class<?> json;
        try { json = Class.forName("com.fasterxml.jackson.databind.ObjectMapper"); }
        catch (ClassNotFoundException old) { json = Class.forName("tools.jackson.databind.ObjectMapper"); }
        mapper = json.getConstructor().newInstance();
        read = json.getMethod("readValue", String.class, Class.class);
        write = json.getMethod("writeValueAsString", Object.class);
        result.put("calls", calls);
    }

    private String json(Object value) throws Exception { return (String)write.invoke(mapper, value); }
    private Object parse(String text, Class<?> type) throws Exception { return read.invoke(mapper, text, type); }

    private Object fail(String message) {
        problem = message;
        throw new IllegalArgumentException(message);
    }

    private static boolean simple(Class<?> t) {
        return t.isPrimitive() || t == String.class || t == Boolean.class || t == Character.class
            || t == Byte.class || t == Short.class || t == Integer.class || t == Long.class
            || t == Float.class || t == Double.class || t == java.math.BigDecimal.class || t == java.math.BigInteger.class;
    }

    private Object convert(Object value, Class<?> type) throws Exception {
        if (value == null && type.isPrimitive()) return fail("基本类型不能使用 null");
        if (value == null || type.isInstance(value)) return value;
        if (value instanceof Number && (type == long.class || type == int.class || type == short.class || type == byte.class)
                && (value instanceof Double || value instanceof Float)) return fail("整数参数不能含小数");
        return parse(json(value), type);
    }

    private Object dependency(Class<?> api, Object proxy, Method method, Object[] incoming) throws Throwable {
        if (method.getDeclaringClass() == Object.class) {
            if (method.getName().equals("equals")) return proxy == incoming[0];
            if (method.getName().equals("hashCode")) return System.identityHashCode(proxy);
            return api.getSimpleName() + " (Weave)";
        }
        String name = api.getSimpleName() + "." + method.getName();
        if (calls.size() >= 64) return fail("接口调用超过 64 次，请缩小回放范围");
        Object[] args = incoming == null ? new Object[0] : incoming;
        // Never stringify an arbitrary argument with getters or match a query
        // against a different input. One exact signature and tuple per stub.
        for (Object arg : args) {
            if (arg != null && !simple(arg.getClass())) return fail(name + " 含复杂调用参数，请配置专用测试入口");
        }
        String text = json(args);
        String label = name + "(" + text.substring(1, text.length()-1) + ")";
        if (label.length() > 180 || label.matches("(?i).*(secret|passwd|password|token|authorization|cookie|api.key).*"))
            return fail("依赖参数过长或包含敏感信息，请配置专用测试入口");
        calls.add(label);
        Class<?> type = method.getReturnType();
        String signature = MethodType.methodType(type, method.getParameterTypes()).toMethodDescriptorString();
        byte[] keyBytes = (api.getName() + "." + method.getName() + signature + text).getBytes(StandardCharsets.UTF_8);
        String key = Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(keyBytes));
        if (!simple(type) || type == void.class) return fail(name + " 需要专用的返回对象或写操作替身");
        if (!stubs.containsKey(key)) {
            result.putIfAbsent("need", Map.of("key", key, "label", label, "type", type.getSimpleName()));
            throw new IllegalStateException("Missing response");
        }
        String value = stubs.get(key);
        if ((type == boolean.class || type == Boolean.class) && !"true".equals(value) && !"false".equals(value))
            return fail(name + " 需要 true 或 false");
        try { return convert(value, type); }
        catch (Exception ex) { return fail(name + " 的返回值应为 " + type.getSimpleName()); }
    }

    private Class<?> load(String name) throws Exception { return Class.forName(name, false, loader); }

    private void register(GenericApplicationContext context, List<String> beans, List<String> interfaces) throws Exception {
        // Register only injection processors. No @Configuration, scheduled work,
        // @Bean factories, transaction advice or broad package initialization.
        var factory = context.getDefaultListableBeanFactory();
        var autowired = new AutowiredAnnotationBeanPostProcessor();
        autowired.setBeanFactory(factory);
        factory.addBeanPostProcessor(autowired);
        try {
            var resources = new org.springframework.context.annotation.CommonAnnotationBeanPostProcessor();
            resources.setBeanFactory(factory);
            factory.addBeanPostProcessor(resources);
        } catch (NoClassDefFoundError missing) {
            throw new IllegalStateException("Missing Spring annotations");
        }
        for (String id : interfaces) {
            Class<?> api = load(id);
            if (!api.isInterface()) fail(api.getSimpleName() + " 不是接口，请提供可识别的具体实现");
            factory.registerSingleton(id, Proxy.newProxyInstance(loader, new Class<?>[]{api},
                (proxy, method, args) -> dependency(api, proxy, method, args)));
        }
        for (String id : beans) context.registerBeanDefinition(id, new RootBeanDefinition(load(id)));
    }

    @SuppressWarnings("unchecked")
    private void run() throws Exception {
        var input = (Map<String,Object>)parse(new String(System.in.readAllBytes(), StandardCharsets.UTF_8), Map.class);
        stubs = (Map<String,String>)input.get("stubs");
        String phase = "无法加载业务方法，请核对构建与 JDK 版本";
        try (var context = new GenericApplicationContext()) {
            Class<?> owner = load((String)input.get("owner"));
            MethodType signature = MethodType.fromMethodDescriptorString((String)input.get("descriptor"), loader);
            Method method = owner.getDeclaredMethod((String)input.get("method"), signature.parameterArray());
            if (Modifier.isStatic(method.getModifiers()) || method.getReturnType() != signature.returnType()
                || !method.trySetAccessible()) fail("方法签名与构建不匹配");
            phase = "无法组装业务 Bean，请检查注入条件或配置专用测试入口";
            register(context, (List<String>)input.get("beans"), (List<String>)input.get("interfaces"));
            context.refresh();
            Object target = context.getBean(owner);
            phase = "参数与方法声明不匹配，请检查类型和数值范围";
            var values = (List<Object>)input.get("args");
            Object[] args = new Object[signature.parameterCount()];
            for (int i = 0; i < args.length; i++) args[i] = convert(values.get(i), signature.parameterType(i));
            phase = "无法读取方法结果，请配置专用测试入口";
            try {
                Object output = method.invoke(target, args);
                String value = method.getReturnType() == void.class ? "正常完成" :
                    output == null || simple(output.getClass()) ? String.valueOf(output) : json(output);
                result.put("value", value);
                result.put("thrown", false);
            } catch (InvocationTargetException ex) {
                result.put("value", ex.getCause().getClass().getSimpleName());
                result.put("thrown", true);
            }
        } catch (Throwable ex) {
            if (problem == null) problem = phase + " · " + ex.getClass().getSimpleName();
        }
        if (result.containsKey("need")) {
            result.put("value", "缺少依赖返回值");
            result.put("thrown", false);
        } else if (problem != null) result.put("problem", problem);
        System.out.println("WEAVE_RESULT " + json(result));
    }

    public static void main(String[] ignored) throws Exception { new WeaveSpringReplay().run(); }
}
