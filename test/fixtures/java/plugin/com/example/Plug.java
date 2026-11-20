package com.example;
import org.bukkit.*;
import java.util.function.Supplier;
public class Plug {
    static final long BIG = 1234567890123L;
    static final double PI2 = 6.283185307179586;
    static final float F = 1.5f;
    public void run(Thing t, Kind[] kinds) {
        t.old();
        t.kept(1, BIG);
        t.inherited();
        t.upper();
        int c = t.count;
        String s = Thing.CONST + c;
        Gone.hello();
        Kind k = Kind.BETA;
        k.ordinal();
        Supplier<String> sup = t::name;
        Shaded.help();
        String cb = "org.bukkit.craftbukkit." + s;
        Object h = new org.bukkit.craftbukkit.v1_19_R3.CraftServer().getHandle();
        String v = org.bukkit.Thing.class.getPackage().getName().split("[.]")[3];
    }
}
class Shaded { static void help() {} }
