package com.example;

import org.bukkit.Server;

public class Spig {
    /** Spigot-only call, the kind plugins skip on Paper */
    public Object bungee() { return new Server.Spigot().getConfig(); }
}
