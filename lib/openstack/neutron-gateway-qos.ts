type GatewayQosFields = {
  external_gateway_info?: { qos_policy_id?: string | null } | null;
  qos_policy_id?: string | null;
  qos_network_policy_id?: string | null;
};

export function neutronPrimaryGatewayQos(router: GatewayQosFields) {
  const gateway = router.external_gateway_info;
  if (gateway === undefined) return null;
  if (gateway === null) return { direct: null, inherited: null };
  const direct = router.qos_policy_id;
  const nested = gateway.qos_policy_id;
  if (direct !== undefined && nested !== undefined && direct !== nested)
    return null;
  const policyId = direct === undefined ? nested : direct;
  if (policyId === undefined && router.qos_network_policy_id)
    return null;
  // Neutron omits the QoS fields entirely when the primary gateway has no binding.
  return { direct: policyId ?? null, inherited: router.qos_network_policy_id ?? null };
}
