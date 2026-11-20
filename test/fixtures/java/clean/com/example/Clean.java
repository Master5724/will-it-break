package com.example;
import org.bukkit.Thing;
public class Clean { public String go(Thing t) { t.inherited(); return t.kept(1, 2L) + t.count + t.hashCode(); } }
