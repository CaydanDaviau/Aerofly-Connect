package com.aeroflyconnect.app;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;

/** Pilot checklists per aircraft family and flight phase. Pure data + tick state (tested with plain javac). */
final class Checklist {
    static final int PRE = 0, TAXI = 1, TOFF = 2, CRZ = 3, APP = 4, LDG = 5, SHUT = 6;
    static final String[][] PHASES = {
        {"Preflight", "Pré-voo"}, {"Taxi", "Táxi"}, {"Takeoff", "Decolagem"}, {"Cruise", "Cruzeiro"},
        {"Approach", "Aproximação"}, {"Landing", "Pouso"}, {"Shutdown", "Corte"}
    };
    /** One entry: english, portuguese, expected response. */
    static String[] i(String en, String pt, String r) { return new String[] { en, pt, r }; }

    private static final HashSet<String> done = new HashSet<String>();
    static volatile int sel = -1;      // -1 = follow the flight automatically
    private static boolean flown;

    static void reset() { done.clear(); sel = -1; flown = false; }
    static boolean isDone(String fam, int ph, int idx) { return done.contains(fam + ph + ":" + idx); }
    static void toggle(String fam, int ph, int idx) { String k = fam + ph + ":" + idx; if (!done.remove(k)) done.add(k); }
    static void clearPhase(String fam, int ph) {
        for (int n = 0; n < 40; n++) done.remove(fam + ph + ":" + n);
    }
    static int doneCount(String fam, int ph) {
        int c = 0, n = items(fam, ph).size();
        for (int k = 0; k < n; k++) if (isDone(fam, ph, k)) c++;
        return c;
    }

    /** Aircraft family from the model field ("B738", "A320", "C172"...). */
    static String family(String model) {
        String m = model == null ? "" : model.trim().toUpperCase();
        if (m.startsWith("A3") || m.startsWith("AIRBUS") || m.contains("A320") || m.contains("A321") || m.contains("A330") || m.contains("A350")) return "AIRBUS";
        if (m.startsWith("B7") || m.startsWith("BOEING") || m.contains("737") || m.contains("777") || m.contains("787") || m.contains("747")) return "BOEING";
        if (m.startsWith("AT7") || m.startsWith("DH8") || m.startsWith("E1") || m.startsWith("E19") || m.startsWith("CRJ") || m.contains("ATR") || m.contains("DASH")) return "REGIONAL";
        return "GA";
    }
    static String familyName(String fam, boolean pt) {
        if (fam.equals("AIRBUS")) return "Airbus";
        if (fam.equals("BOEING")) return "Boeing";
        if (fam.equals("REGIONAL")) return pt ? "Regional" : "Regional";
        return pt ? "Aviação geral" : "General aviation";
    }

    /** Phase to show while following the flight. */
    static int auto(boolean hasPos, boolean air, boolean onRwy, double gs, int etaMin) {
        if (air) { flown = true; return (etaMin >= 0 && etaMin <= 25) ? APP : CRZ; }
        if (!hasPos) return PRE;
        if (flown) return gs < 3 ? SHUT : LDG;
        if (onRwy) return TOFF;
        return gs >= 3 ? TAXI : PRE;
    }

    static List<String[]> items(String fam, int ph) {
        boolean jet = fam.equals("AIRBUS") || fam.equals("BOEING");
        boolean ga = fam.equals("GA");
        boolean ab = fam.equals("AIRBUS");
        List<String[]> l = new ArrayList<String[]>();
        switch (ph) {
        case PRE:
            if (ga) {
                l.add(i("Documents / weight & balance", "Documentos / peso e balanceamento", "CHECKED"));
                l.add(i("Fuel quantity", "Quantidade de combustível", "CHECKED"));
                l.add(i("Parking brake", "Freio de estacionamento", "SET"));
                l.add(i("Master switch", "Chave geral", "ON"));
                l.add(i("Flight controls", "Comandos de voo", "FREE"));
                l.add(i("Mixture", "Mistura", "RICH"));
                l.add(i("Beacon / strobe", "Beacon / strobe", "ON"));
                l.add(i("Engine start", "Partida do motor", "CLEAR PROP"));
                l.add(i("Oil pressure", "Pressão do óleo", "GREEN"));
            } else {
                l.add(i("Flight plan / route loaded", "Plano de voo / rota carregada", "CHECKED"));
                l.add(i("Fuel and payload", "Combustível e carga", "CHECKED"));
                l.add(i("Parking brake", "Freio de estacionamento", "SET"));
                l.add(i("Battery / external power", "Bateria / energia externa", "ON"));
                l.add(i(ab ? "ADIRS" : "IRS / alignment", ab ? "ADIRS" : "IRS / alinhamento", "NAV"));
                l.add(i("Seat belts / signs", "Cintos / avisos", "ON"));
                l.add(i("Altimeter", "Altímetro", "QNH SET"));
                l.add(i("Transponder", "Transponder", "STBY"));
                l.add(i("Beacon", "Beacon", "ON"));
                l.add(i("Startup & pushback clearance", "Autorização de partida e pushback", "OBTAINED"));
                l.add(i("Engine start", "Partida dos motores", "CLEAR"));
            }
            break;
        case TAXI:
            l.add(i("Taxi clearance", "Autorização de táxi", "OBTAINED"));
            l.add(i("Brakes", "Freios", "CHECKED"));
            l.add(i("Flight instruments", "Instrumentos de voo", "CHECKED"));
            if (jet) l.add(i("Flaps", "Flaps", "TAKEOFF SET"));
            else l.add(i("Flaps / trim", "Flaps / compensador", "SET"));
            if (jet) l.add(i("Flight controls", "Comandos de voo", "CHECKED"));
            l.add(i("Taxi lights", "Luzes de táxi", "ON"));
            l.add(i("Taxi speed", "Velocidade de táxi", "WITHIN LIMITS"));
            break;
        case TOFF:
            l.add(i("Takeoff clearance", "Autorização de decolagem", "OBTAINED"));
            l.add(i("Departure runway", "Pista de saída", "CONFIRMED"));
            if (ga) {
                l.add(i("Fuel selector", "Seletor de combustível", "BOTH"));
                l.add(i("Trim", "Compensador", "TAKEOFF"));
                l.add(i("Doors / belts", "Portas / cintos", "SECURE"));
                l.add(i("Run-up / magnetos", "Teste de motor / magnetos", "DONE"));
            } else {
                l.add(i("Flaps", "Flaps", "SET"));
                l.add(i("Trim", "Compensador", "SET"));
                l.add(i("Transponder", "Transponder", "ON"));
                l.add(i("Landing / strobe lights", "Luzes de pouso / strobe", "ON"));
                l.add(i(ab ? "Auto-brake" : "Autobrake", ab ? "Auto-brake" : "Autobrake", "RTO"));
            }
            l.add(i("Takeoff power", "Potência de decolagem", "SET"));
            break;
        case CRZ:
            l.add(i("Gear", "Trem de pouso", "UP"));
            l.add(i("Flaps", "Flaps", "UP"));
            if (jet) l.add(i("Speed below 10000 ft", "Velocidade abaixo de 10000 ft", "MAX 250"));
            l.add(i("Altimeter", "Altímetro", "STD at transition"));
            l.add(i("Cruise power / speed", "Potência / velocidade de cruzeiro", "SET"));
            if (!ga) l.add(i("Seat belt sign", "Aviso de cintos", "AS REQUIRED"));
            l.add(i("Fuel", "Combustível", "MONITORED"));
            l.add(i("Next ATC frequency", "Próxima frequência ATC", "READY"));
            break;
        case APP:
            l.add(i("ATIS / weather", "ATIS / meteorologia", "RECEIVED"));
            l.add(i("Altimeter", "Altímetro", "QNH SET"));
            l.add(i("Arrival runway / approach", "Pista de chegada / aproximação", "CONFIRMED"));
            if (jet) {
                l.add(i("Speed below 10000 ft", "Velocidade abaixo de 10000 ft", "250 KT"));
                l.add(i("Approach briefing", "Briefing de aproximação", "DONE"));
                l.add(i(ab ? "Auto-brake" : "Autobrake", ab ? "Auto-brake" : "Autobrake", "SET"));
            } else l.add(i("Fuel selector / mixture", "Seletor de combustível / mistura", "SET"));
            l.add(i("Landing lights", "Luzes de pouso", "ON"));
            l.add(i("Seat belts", "Cintos", "ON"));
            l.add(i("Flaps and gear", "Flaps e trem de pouso", "AS SCHEDULED"));
            break;
        case LDG:
            l.add(i("Landing clearance", "Autorização de pouso", "OBTAINED"));
            l.add(i("Gear", "Trem de pouso", "DOWN"));
            l.add(i("Flaps", "Flaps", "LANDING"));
            if (jet) l.add(i("Speedbrake", "Speedbrake", "ARMED"));
            l.add(i("Stabilized approach", "Aproximação estabilizada", "CHECKED"));
            l.add(i("After landing: flaps", "Após o pouso: flaps", "UP"));
            if (jet) l.add(i("After landing: speedbrake", "Após o pouso: speedbrake", "RETRACT"));
            l.add(i("Runway vacated", "Pista livre", "REPORT TO ATC"));
            l.add(i("Strobe / landing lights", "Strobe / luzes de pouso", "OFF"));
            l.add(i("Taxi to gate", "Táxi até o portão", "REQUESTED"));
            break;
        default:
            l.add(i("Parking brake", "Freio de estacionamento", "SET"));
            l.add(i(ga ? "Engine" : "Engines", ga ? "Motor" : "Motores", "SHUT DOWN"));
            l.add(i("Beacon", "Beacon", "OFF"));
            l.add(i("Seat belts", "Cintos", "OFF"));
            l.add(i("Transponder", "Transponder", "STBY"));
            if (!ga) l.add(i("Battery / external power", "Bateria / energia externa", "OFF"));
            else l.add(i("Master switch", "Chave geral", "OFF"));
            l.add(i("Stop the flight in the app", "Parar o voo no app", "DONE"));
        }
        return l;
    }

    public static void main(String[] a) {
        String[] models = { "B738", "A320", "C172", "AT72", "E190", "", "B77W", "DH8D" };
        for (String m : models) {
            String f = family(m); int total = 0;
            for (int p = 0; p < PHASES.length; p++) total += items(f, p).size();
            System.out.println(m + " -> " + f + " items=" + total);
        }
        reset();
        check(auto(false, false, false, 0, -1) == PRE, "no pos = preflight");
        check(auto(true, false, false, 10, -1) == TAXI, "moving = taxi");
        check(auto(true, false, true, 5, -1) == TOFF, "on runway = takeoff");
        check(auto(true, true, false, 250, 60) == CRZ, "air far = cruise");
        check(auto(true, true, false, 200, 12) == APP, "air near = approach");
        check(auto(true, false, false, 20, -1) == LDG, "after flight moving = landing");
        check(auto(true, false, false, 0, -1) == SHUT, "after flight stopped = shutdown");
        toggle("GA", PRE, 2); check(isDone("GA", PRE, 2) && doneCount("GA", PRE) == 1, "toggle on");
        toggle("GA", PRE, 2); check(!isDone("GA", PRE, 2), "toggle off");
        toggle("GA", PRE, 1); clearPhase("GA", PRE); check(doneCount("GA", PRE) == 0, "clear phase");
        System.out.println("ALL OK");
    }
    private static void check(boolean ok, String n) { if (!ok) throw new RuntimeException("FAIL " + n); System.out.println("PASS " + n); }
}
