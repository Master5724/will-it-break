import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Constructor;
import java.lang.reflect.Modifier;
import java.util.ArrayDeque;
import java.util.LinkedHashMap;
import java.util.Map;

/*
 * Prints, as JSON in the ApiClass shape, the public/protected members of the
 * given JDK classes and of all their supertypes. build-index.ts runs it with
 * the JDK supertypes the server API extends (Object, Enum, Iterable, ...).
 * Usage: java scripts/JdkDump.java java/lang/Object java/lang/Enum ...
 */
public class JdkDump {
    static String desc(Class<?> c) {
        if (c == int.class) return "I";
        if (c == long.class) return "J";
        if (c == boolean.class) return "Z";
        if (c == byte.class) return "B";
        if (c == char.class) return "C";
        if (c == short.class) return "S";
        if (c == float.class) return "F";
        if (c == double.class) return "D";
        if (c == void.class) return "V";
        if (c.isArray()) return c.getName().replace('.', '/');
        return "L" + c.getName().replace('.', '/') + ";";
    }

    static String args(Class<?>[] ps) {
        StringBuilder b = new StringBuilder("(");
        for (Class<?> p : ps) b.append(desc(p));
        return b.append(")").toString();
    }

    static boolean visible(int m) { return (m & (Modifier.PUBLIC | Modifier.PROTECTED)) != 0; }

    static String q(String s) { return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""; }

    public static void main(String[] argv) throws Exception {
        Map<String, String> out = new LinkedHashMap<>();
        ArrayDeque<String> todo = new ArrayDeque<>(java.util.List.of(argv));
        while (!todo.isEmpty()) {
            String name = todo.pop();
            if (out.containsKey(name)) continue;
            Class<?> c;
            try { c = Class.forName(name.replace('/', '.'), false, null); }
            catch (ClassNotFoundException e) { System.err.println("skip " + name); out.put(name, null); continue; }
            String kind = c.isInterface() ? "i" : c.isEnum() ? "e" : "c";
            StringBuilder f = new StringBuilder(), m = new StringBuilder();
            for (Field x : c.getDeclaredFields())
                if (visible(x.getModifiers())) f.append(f.length() > 0 ? "," : "").append(q(x.getName() + ":" + desc(x.getType())));
            for (Method x : c.getDeclaredMethods())
                if (visible(x.getModifiers())) m.append(m.length() > 0 ? "," : "").append(q(x.getName() + args(x.getParameterTypes()) + desc(x.getReturnType())));
            for (Constructor<?> x : c.getDeclaredConstructors())
                if (visible(x.getModifiers())) m.append(m.length() > 0 ? "," : "").append(q("<init>" + args(x.getParameterTypes()) + "V"));
            StringBuilder j = new StringBuilder("{\"k\":" + q(kind));
            if (c.getSuperclass() != null) {
                String s = c.getSuperclass().getName().replace('.', '/');
                j.append(",\"s\":").append(q(s));
                todo.push(s);
            } else if (c.isInterface()) {
                j.append(",\"s\":\"java/lang/Object\"");
                todo.push("java/lang/Object");
            }
            Class<?>[] is = c.getInterfaces();
            if (is.length > 0) {
                j.append(",\"i\":[");
                for (int k = 0; k < is.length; k++) {
                    String n = is[k].getName().replace('.', '/');
                    j.append(k > 0 ? "," : "").append(q(n));
                    todo.push(n);
                }
                j.append("]");
            }
            j.append(",\"f\":[").append(f).append("],\"m\":[").append(m).append("]}");
            out.put(name, j.toString());
        }
        StringBuilder all = new StringBuilder("{");
        for (Map.Entry<String, String> e : out.entrySet()) {
            if (e.getValue() == null) continue;
            all.append(all.length() > 1 ? ",\n" : "").append(q(e.getKey())).append(":").append(e.getValue());
        }
        System.out.println(all.append("}"));
    }
}
