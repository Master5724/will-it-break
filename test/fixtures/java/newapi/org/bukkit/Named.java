package org.bukkit;
public interface Named { String name(); default String upper() { return name().toUpperCase(); } }
