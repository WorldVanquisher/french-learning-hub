#!/usr/bin/env python3
"""INV2-001: every instance's Compose network has a fixed /28 derived from its instance number, and
FLH_AUTH_TRUSTED_PROXIES is that network's gateway. Standard library only; uses test_flh_invite.Case."""
import ipaddress
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_flh_invite import Case  # noqa: E402


class Subnet(Case):
    def meta(self, name):
        with open(self.path(name, "instance.json")) as fh:
            return json.load(fh)

    def override(self, name):
        with open(self.path(name, "override.yaml")) as fh:
            return fh.read()

    def test_first_instances_get_the_documented_subnets(self):
        self.ok("new", "alice")
        self.ok("new", "bruno")
        a, b = self.meta("alice"), self.meta("bruno")
        self.assertEqual((a["index"], a["subnet"], a["gateway"]), (1, "10.250.0.16/28", "10.250.0.17"))
        self.assertEqual((b["index"], b["subnet"], b["gateway"]), (2, "10.250.0.32/28", "10.250.0.33"))

    def test_gateway_is_the_trusted_proxy_and_the_override_pins_the_network(self):
        self.ok("new", "alice")
        m = self.meta("alice")
        self.assertEqual(self.settings("alice")["FLH_AUTH_TRUSTED_PROXIES"], m["gateway"] + "/32")
        text = self.override("alice")
        self.assertIn("networks:\n  default:\n    ipam:", text)
        self.assertIn(f"- subnet: {m['subnet']}", text)
        self.assertIn(f"gateway: {m['gateway']}", text)
        self.assertIn("image: flh-invite-alice:local", text)

    def test_subnets_are_small_private_and_never_overlap(self):
        names = ["alice", "bruno", "chloe", "dario", "elise"]
        for n in names:
            self.ok("new", n)
        nets = [ipaddress.ip_network(self.meta(n)["subnet"]) for n in names]
        for net in nets:
            self.assertEqual(net.prefixlen, 28)
            self.assertTrue(net.subnet_of(ipaddress.ip_network("10.250.0.0/16")))
        for i, x in enumerate(nets):
            for y in nets[i + 1:]:
                self.assertFalse(x.overlaps(y), (x, y))

    def test_a_subnet_is_not_reused_after_purge(self):
        self.ok("new", "alice")
        first = self.meta("alice")["subnet"]
        self.ok("remove", "alice", stdin="alice\nremove\n")
        self.ok("purge", "alice", stdin="alice\ndelete\n")
        self.ok("new", "alice2")
        self.assertNotEqual(self.meta("alice2")["subnet"], first)

    def test_an_overlapping_existing_subnet_is_skipped(self):
        self.ok("new", "alice")
        p = self.path("alice", "instance.json")
        m = self.meta("alice")
        m["subnet"], m["gateway"] = "10.250.0.32/28", "10.250.0.33"  # what index 2 would be
        with open(p, "w") as fh:
            json.dump(m, fh)
        self.ok("new", "bruno")
        a, b = ipaddress.ip_network(self.meta("alice")["subnet"]), ipaddress.ip_network(self.meta("bruno")["subnet"])
        self.assertFalse(a.overlaps(b))

    def test_a_host_route_on_the_subnet_is_skipped(self):
        route = os.path.join(self.tmp, "route")
        # /proc/net/route format: Iface Destination Gateway Flags RefCnt Use Metric Mask ...; 10.250.0.16 little-endian = 1000FA0A
        with open(route, "w") as fh:
            fh.write("Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n"
                     "br-x\t1000FA0A\t00000000\t0001\t0\t0\t0\tF0FFFFFF\t0\t0\t0\n"
                     "eth0\t00000000\t0100A8C0\t0003\t0\t0\t0\t00000000\t0\t0\t0\n")
        self.ok("new", "alice", env={"FLH_INVITE_ROUTES": route})
        self.assertEqual(self.meta("alice")["subnet"], "10.250.0.32/28")  # index 1 was taken by the route

    def test_pool_exhausted(self):
        for n in ("alice", "bruno", "chloe"):
            self.ok("new", n, "--subnet-pool", "10.250.0.0/26")  # 4 blocks of 16, block 0 unused
        self.refused("new", "dario", "--subnet-pool", "10.250.0.0/26", contains="subnet")

    def test_pool_must_be_a_private_10_range_of_sensible_size(self):
        for bad in ("172.20.0.0/16", "192.168.0.0/24", "10.0.0.0/8", "10.250.0.0/28", "10.250.0.0/16,10.1.0.0/16", "x"):
            self.refused("new", "alice", "--subnet-pool", bad, contains="subnet-pool")
        self.assertEqual(self.calls(), [])

    def test_trusted_proxies_must_stay_the_gateway_unless_chosen_at_new(self):
        self.ok("new", "alice")
        self.fake_database("alice")
        self.edit_settings("alice", "FLH_AUTH_TRUSTED_PROXIES=10.250.0.17/32", "FLH_AUTH_TRUSTED_PROXIES=172.16.0.0/12")
        self.refused("up", "alice", contains="FLH_AUTH_TRUSTED_PROXIES")
        self.assertEqual([c for c in self.calls() if "up" in c], [])
        self.ok("new", "bruno", "--trusted-proxies", "127.0.0.1/32")
        self.assertTrue(self.meta("bruno")["trusted_proxies_override"])
        self.ok("up", "bruno")

    def test_a_changed_subnet_in_instance_json_is_refused(self):
        self.ok("new", "alice")
        m = self.meta("alice")
        m["subnet"], m["gateway"], m["trusted_proxies"] = "10.250.9.0/28", "10.250.9.1", "10.250.9.1/32"
        with open(self.path("alice", "instance.json"), "w") as fh:
            json.dump(m, fh)
        self.refused("up", "alice", contains="override")
        self.assertEqual(self.calls(), [])

    def test_an_instance_without_a_subnet_is_refused_with_advice(self):
        self.ok("new", "alice")
        m = self.meta("alice")
        for k in ("index", "subnet", "gateway"):
            del m[k]
        with open(self.path("alice", "instance.json"), "w") as fh:
            json.dump(m, fh)
        self.refused("check", "alice", contains="subnet")

    def test_list_shows_the_subnet(self):
        self.ok("new", "alice")
        self.assertIn("10.250.0.16/28", self.ok("list").stdout)


if __name__ == "__main__":
    unittest.main()
