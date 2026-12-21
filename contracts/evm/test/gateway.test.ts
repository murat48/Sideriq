import { expect } from "chai";
import { ethers } from "hardhat";

const S7 = 10_000_000n;
const STELLAR_EID = 40600;
const ARB_EID = 40231;
// Stellar gateway contract id (32-byte payload of its C... strkey) used as the peer.
const STELLAR_PEER = "0x" + "11".repeat(32);

function instrument(s: string) {
  const b = Buffer.alloc(12);
  b.write(s, "ascii");
  return "0x" + b.toString("hex");
}

/** docs/SPEC.md Journey D example as a protected-order intent. */
function specOrder(owner = "0x" + "22".repeat(32)) {
  return {
    ownerType: 0,
    owner,
    instrument: instrument("TGOLD"),
    orderType: 2,
    amountIn: 1000n * S7,
    limitPrice: 4000n * S7,
    minOut: S7 / 4n,
    payoffType: 2,
    strikeHigh: 3800n * S7,
    strikeLow: 3400n * S7,
    protectQty: S7 / 4n,
    maxPremium: 12n * S7,
    expiryMin: 1_802_592_000n,
    expiryMax: 1_802_764_800n,
    deadline: 1_800_003_600n,
  };
}

/** Shared cross-implementation vector (also asserted in Rust and TS). */
export const VECTOR_ORDER_ID = "0x" + "ab".repeat(32);
export const VECTOR_HEX =
  "0101" + "ab".repeat(32) + "00" + "22".repeat(32) + "54474f4c4400000000000000" + "02" +
  (1000n * S7).toString(16).padStart(32, "0") + (4000n * S7).toString(16).padStart(32, "0") + (S7 / 4n).toString(16).padStart(32, "0") +
  "02" + (3800n * S7).toString(16).padStart(32, "0") + (3400n * S7).toString(16).padStart(32, "0") +
  (S7 / 4n).toString(16).padStart(32, "0") + (12n * S7).toString(16).padStart(32, "0") +
  (1_802_592_000n).toString(16).padStart(16, "0") + (1_802_764_800n).toString(16).padStart(16, "0") + (1_800_003_600n).toString(16).padStart(16, "0") +
  "00".repeat(32) + "33".repeat(32) + "44".repeat(32);

async function deploy() {
  const [owner, user, other] = await ethers.getSigners();
  const ep = await (await ethers.getContractFactory("EndpointV2Mock")).deploy(ARB_EID);
  const gw = await (await ethers.getContractFactory("SideriqIntentGateway")).deploy(await ep.getAddress(), owner.address, STELLAR_EID, ethers.ZeroAddress);
  await gw.setPeer(STELLAR_EID, STELLAR_PEER);
  return { owner, user, other, ep, gw };
}

function ack(orderId: string, status: number, stellarOrder = 0n, amount = 0n, pos = 0n) {
  return ethers.solidityPacked(["uint8", "uint8", "bytes32", "uint8", "uint64", "uint128", "uint64"], [1, 0x81, orderId, status, stellarOrder, amount, pos]);
}

describe("SideriqCodec", () => {
  it("matches the shared 313-byte vector", async () => {
    const h = await (await ethers.getContractFactory("CodecHarness")).deploy();
    const out = await h.encode(VECTOR_ORDER_ID, specOrder(), "0x" + "00".repeat(32), "0x" + "33".repeat(32), "0x" + "44".repeat(32));
    expect(out.length).to.equal(2 + 313 * 2);
    expect(out).to.equal("0x" + VECTOR_HEX);
  });

  it("rejects what the Stellar decoder rejects", async () => {
    const h = await (await ethers.getContractFactory("CodecHarness")).deploy();
    const z = "0x" + "00".repeat(32);
    const bad = (patch: object) => h.encode(z, { ...specOrder(), ...patch }, z, z, z);
    await expect(bad({ ownerType: 2 })).to.be.revertedWithCustomError(h, "InvalidOrder").withArgs(4);
    await expect(bad({ instrument: instrument("tgold") })).to.be.revertedWithCustomError(h, "InvalidOrder").withArgs(7);
    await expect(bad({ orderType: 3 })).to.be.revertedWithCustomError(h, "InvalidOrder").withArgs(5);
    await expect(bad({ payoffType: 5 })).to.be.revertedWithCustomError(h, "InvalidOrder").withArgs(6);
    await expect(bad({ protectQty: S7 })).to.be.revertedWithCustomError(h, "InvalidOrder").withArgs(9);
    await expect(bad({ strikeLow: 3800n * S7 })).to.be.revertedWithCustomError(h, "InvalidOrder").withArgs(9);
    await expect(bad({ amountIn: 2n ** 127n })).to.be.revertedWithCustomError(h, "InvalidOrder").withArgs(8);
    await expect(bad({ orderType: 1 })).to.be.revertedWithCustomError(h, "InvalidOrder").withArgs(9);
  });
});

describe("SideriqIntentGateway", () => {
  it("sends an intent to the Stellar peer and records it", async () => {
    const { ep, gw, user } = await deploy();
    const expectedId = await gw.nextOrderId(user.address);
    const fee = await gw.quoteSubmit(specOrder(), user.address, "0x");
    await expect(gw.connect(user).submitIntent(specOrder(), "0x", { value: fee.nativeFee })).to.emit(gw, "IntentSent");
    expect(await ep.lastDstEid()).to.equal(STELLAR_EID);
    expect(await ep.lastReceiver()).to.equal(STELLAR_PEER);
    const msg = await ep.lastMessage();
    expect((msg.length - 2) / 2).to.equal(313);
    expect(msg.slice(6, 70)).to.equal(expectedId.slice(2));
    const i = await gw.intents(expectedId);
    expect(i.user).to.equal(user.address);
    expect(i.status).to.equal(1n);
    expect(await gw.nonces(user.address)).to.equal(1n);
    expect(await gw.nextOrderId(user.address)).to.not.equal(expectedId);
  });

  it("applies ACKs from the Stellar peer only, monotonically", async () => {
    const { ep, gw, user } = await deploy();
    const id = await gw.nextOrderId(user.address);
    await gw.connect(user).submitIntent(specOrder(), "0x", { value: 10n ** 12n });
    const origin = (nonce: number, sender = STELLAR_PEER, srcEid = STELLAR_EID) => ({ srcEid, sender, nonce });
    const g = (n: number) => ethers.zeroPadValue(ethers.toBeHex(n), 32);

    await ep.deliver(await gw.getAddress(), origin(1), g(1), ack(id, 2, 7n, 1012n * S7));
    let i = await gw.intents(id);
    expect(i.status).to.equal(3n); // Funded
    expect(i.stellarOrder).to.equal(7n);

    // spoofed sender
    await expect(ep.deliver(await gw.getAddress(), origin(2, "0x" + "99".repeat(32)), g(2), ack(id, 4))).to.be.revertedWithCustomError(gw, "OnlyPeer");
    // replay of an already delivered nonce
    await expect(ep.deliver(await gw.getAddress(), origin(1), g(1), ack(id, 2))).to.be.revertedWith("already delivered");
    // malformed and unknown
    await expect(ep.deliver(await gw.getAddress(), origin(3), g(3), "0x0181")).to.be.revertedWithCustomError(gw, "InvalidAck");
    await expect(ep.deliver(await gw.getAddress(), origin(4), g(4), ack("0x" + "55".repeat(32), 2))).to.be.revertedWithCustomError(gw, "UnknownIntent");

    // stale RECEIVED after FUNDED is ignored, EXECUTED is terminal
    await ep.deliver(await gw.getAddress(), origin(5), g(5), ack(id, 1));
    expect((await gw.intents(id)).status).to.equal(3n);
    await ep.deliver(await gw.getAddress(), origin(6), g(6), ack(id, 3, 7n, 2_555_756n, 2n));
    i = await gw.intents(id);
    expect(i.status).to.equal(4n);
    expect(i.optionPosition).to.equal(2n);
    await ep.deliver(await gw.getAddress(), origin(7), g(7), ack(id, 4));
    expect((await gw.intents(id)).status).to.equal(4n);
    await expect(gw.connect(user).requestCancel(id, "0x", { value: 10n ** 12n })).to.be.revertedWithCustomError(gw, "AlreadyFinal");
  });

  it("only the intent owner can request cancellation", async () => {
    const { ep, gw, user, other } = await deploy();
    const id = await gw.nextOrderId(user.address);
    await gw.connect(user).submitIntent(specOrder(), "0x", { value: 10n ** 12n });
    await expect(gw.connect(other).requestCancel(id, "0x", { value: 10n ** 12n })).to.be.revertedWithCustomError(gw, "NotIntentOwner");
    await expect(gw.connect(user).requestCancel(id, "0x", { value: 10n ** 12n })).to.emit(gw, "CancelRequested");
    expect(await ep.lastMessage()).to.equal(ethers.solidityPacked(["uint8", "uint8", "bytes32"], [1, 2, id]));
    expect((await gw.intents(id)).cancelRequested).to.equal(true);
  });

  it("holds no funds and rejects invalid intents before paying LayerZero", async () => {
    const { gw, user } = await deploy();
    await expect(gw.connect(user).submitIntent({ ...specOrder(), instrument: instrument("") }, "0x", { value: 10n ** 12n })).to.be.revertedWithCustomError(gw, "InvalidOrder");
    expect(await ethers.provider.getBalance(await gw.getAddress())).to.equal(0n);
  });
});

// Stellar TESTUSD OFT adapter (32-byte contract id) peered with the EVM TESTUSD OFT.
const STELLAR_OFT_PEER = "0x" + "77".repeat(32);

async function deployOft() {
  const [owner, user, other] = await ethers.getSigners();
  const ep = await (await ethers.getContractFactory("EndpointV2Mock")).deploy(ARB_EID);
  const oft = await (await ethers.getContractFactory("SideriqTestUSD")).deploy(await ep.getAddress(), owner.address);
  await oft.setPeer(STELLAR_EID, STELLAR_OFT_PEER);
  const gw = await (await ethers.getContractFactory("SideriqIntentGateway")).deploy(await ep.getAddress(), owner.address, STELLAR_EID, await oft.getAddress());
  await gw.setPeer(STELLAR_EID, STELLAR_PEER);
  return { owner, user, other, ep, oft, gw };
}

/** Deliver an inbound OFT transfer from the Stellar adapter (what bridging TESTUSD Stellar -> EVM does). */
let inboundNonce = 100;
async function bridgeIn(ep: any, oft: any, to: string, amount7: bigint) {
  const msg = ethers.solidityPacked(["bytes32", "uint64"], [ethers.zeroPadValue(to, 32), amount7 / 10n]);
  inboundNonce++;
  await ep.deliver(await oft.getAddress(), { srcEid: STELLAR_EID, sender: STELLAR_OFT_PEER, nonce: inboundNonce }, ethers.zeroPadValue(ethers.toBeHex(inboundNonce), 32), msg);
}

describe("TESTUSD OFT + funded intents", () => {
  it("TESTUSD has 7 decimals, no mint, and only appears when bridged from Stellar", async () => {
    const { ep, oft, user } = await deployOft();
    expect(await oft.decimals()).to.equal(7n);
    expect(await oft.sharedDecimals()).to.equal(6n);
    expect(await oft.totalSupply()).to.equal(0n);
    expect((oft as any).mint).to.equal(undefined);
    await bridgeIn(ep, oft, user.address, 1012n * S7);
    expect(await oft.balanceOf(user.address)).to.equal(1012n * S7);
    // a spoofed Stellar sender cannot mint
    await expect(
      ep.deliver(await oft.getAddress(), { srcEid: STELLAR_EID, sender: "0x" + "99".repeat(32), nonce: 1 }, ethers.ZeroHash,
        ethers.solidityPacked(["bytes32", "uint64"], [ethers.zeroPadValue(user.address, 32), 1n])),
    ).to.be.revertedWithCustomError(oft, "OnlyPeer");
  });

  it("sends the escrow through the OFT with the order as compose message", async () => {
    const { ep, oft, gw, user } = await deployOft();
    await bridgeIn(ep, oft, user.address, 1012n * S7);
    await oft.connect(user).approve(await gw.getAddress(), 1012n * S7);
    const id = await gw.nextOrderId(user.address);
    const fee = await gw.quoteFundedSubmit(specOrder(), user.address, "0x");
    await expect(gw.connect(user).submitFundedIntent(specOrder(), "0x", { value: fee.nativeFee }))
      .to.emit(gw, "IntentFunded").withArgs(id, 1012n * S7, (g: string) => g.length === 66);
    // burned here, nothing left with the gateway
    expect(await oft.balanceOf(user.address)).to.equal(0n);
    expect(await oft.balanceOf(await gw.getAddress())).to.equal(0n);
    expect(await oft.totalSupply()).to.equal(0n);
    // the OFT packet goes to the Stellar OFT adapter ...
    expect(await ep.lastDstEid()).to.equal(STELLAR_EID);
    expect(await ep.lastReceiver()).to.equal(STELLAR_OFT_PEER);
    // ... crediting the Stellar gateway, with composeFrom = this gateway and the v1 payload
    const m = (await ep.lastMessage()).slice(2);
    expect("0x" + m.slice(0, 64)).to.equal(STELLAR_PEER);
    expect(BigInt("0x" + m.slice(64, 80))).to.equal((1012n * S7) / 10n);
    expect("0x" + m.slice(80, 144)).to.equal(ethers.zeroPadValue(await gw.getAddress(), 32).toLowerCase());
    const payload = m.slice(144);
    expect(payload.length / 2).to.equal(313);
    expect(payload.slice(4, 68)).to.equal(id.slice(2));
    // fundingRef (payload bytes 217..249) names the OFT
    expect("0x" + payload.slice(217 * 2, 249 * 2)).to.equal(ethers.zeroPadValue(await oft.getAddress(), 32).toLowerCase());
    const i = await gw.intents(id);
    expect(i.user).to.equal(user.address);
    expect(i.status).to.equal(1n);
    expect(await gw.nonces(user.address)).to.equal(1n);
  });

  it("refuses dust, missing approval, missing peer and a disabled OFT", async () => {
    const { ep, oft, gw, user, owner } = await deployOft();
    await bridgeIn(ep, oft, user.address, 2000n * S7);
    // escrow not a multiple of 10 base units (shared decimals 6)
    await expect(gw.quoteFundedSubmit({ ...specOrder(), maxPremium: 12n * S7 + 3n }, user.address, "0x"))
      .to.be.revertedWithCustomError(gw, "DustAmount");
    // no approval
    await expect(gw.connect(user).submitFundedIntent(specOrder(), "0x", { value: 10n ** 12n })).to.be.reverted;
    expect(await oft.balanceOf(user.address)).to.equal(2000n * S7);
    // no Stellar peer configured
    const gw2 = await (await ethers.getContractFactory("SideriqIntentGateway")).deploy(await ep.getAddress(), owner.address, STELLAR_EID, await oft.getAddress());
    await expect(gw2.quoteFundedSubmit(specOrder(), user.address, "0x")).to.be.revertedWithCustomError(gw2, "NoStellarPeer");
    // OFT path disabled
    const gw3 = await (await ethers.getContractFactory("SideriqIntentGateway")).deploy(await ep.getAddress(), owner.address, STELLAR_EID, ethers.ZeroAddress);
    await expect(gw3.quoteFundedSubmit(specOrder(), user.address, "0x")).to.be.revertedWithCustomError(gw3, "OftDisabled");
  });

  it("ACKs for funded intents update status like message-only intents", async () => {
    const { ep, oft, gw, user } = await deployOft();
    await bridgeIn(ep, oft, user.address, 1012n * S7);
    await oft.connect(user).approve(await gw.getAddress(), 1012n * S7);
    const id = await gw.nextOrderId(user.address);
    await gw.connect(user).submitFundedIntent(specOrder(), "0x", { value: 10n ** 12n });
    await ep.deliver(await gw.getAddress(), { srcEid: STELLAR_EID, sender: STELLAR_PEER, nonce: 1 }, ethers.ZeroHash, ack(id, 3, 5n, 2_555_756n, 4n));
    const i = await gw.intents(id);
    expect(i.status).to.equal(4n);
    expect(i.optionPosition).to.equal(4n);
  });
});
