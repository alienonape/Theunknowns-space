// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {UnknownsGTDPass} from "../src/UnknownsGTDPass.sol";

/// @notice Deploy UnknownsGTDPass to ApeChain (chain id 33139).
/// @dev DO NOT RUN THIS FROM CI. This file is the operator script only.
///      Dry-run, when you are ready to look, not to ship:
///        forge script script/Deploy.s.sol --rpc-url apechain
///      Broadcast is a separate human decision:
///        forge script script/Deploy.s.sol --rpc-url apechain --broadcast
///      `owner()` is the OpenSea-verified wallet. The script reverts otherwise.
contract DeployUnknownsGTDPass is Script {
    /// @dev OpenSea-verified wallet. Must match UnknownsGTDPass.OPENSEA_OWNER.
    address internal constant DEFAULT_OWNER = 0x3c10ff39F8E372c03e8Ed03b241655c1BB0ad2bA;
    /// @dev Default play-payment treasury (owner instruction Nov 10 2026). Override with TREASURY_ADDRESS.
    address internal constant DEFAULT_TREASURY = 0xf563fac20FE0f85E573fEFEe0013d5a2062A41d3;

    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address owner = vm.envOr("OWNER_ADDRESS", DEFAULT_OWNER);
        address treasury = vm.envOr("TREASURY_ADDRESS", DEFAULT_TREASURY);
        address minter = vm.envAddress("MINTER_ADDRESS");

        require(block.chainid == 33139, "Refusing to deploy: target must be ApeChain (33139)");
        require(deployer == DEFAULT_OWNER, "Deployer must be the OpenSea-verified wallet");
        require(owner == DEFAULT_OWNER, "OWNER_ADDRESS must be the OpenSea-verified wallet");
        require(minter != address(0), "MINTER_ADDRESS is required");

        vm.startBroadcast(pk);
        UnknownsGTDPass pass = new UnknownsGTDPass(owner, treasury, minter);
        vm.stopBroadcast();

        require(pass.owner() == DEFAULT_OWNER, "owner() is not the OpenSea wallet");
        require(pass.OPENSEA_OWNER() == DEFAULT_OWNER, "contract owner constant drifted");
        require(pass.treasury() == treasury, "treasury mismatch");
        require(pass.minter() == minter, "minter mismatch");
        require(pass.dailyPlayCap() == 0, "cap mismatch");

        console2.log("UnknownsGTDPass", address(pass));
        console2.log("owner()", pass.owner());
        console2.log("treasury", pass.treasury());
        console2.log("minter", pass.minter());
        console2.log("dailyPlayCap", pass.dailyPlayCap());
    }
}
