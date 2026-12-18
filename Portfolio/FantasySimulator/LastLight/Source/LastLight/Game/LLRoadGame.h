#pragma once
#include "CoreMinimal.h"
#include "Game/LLGameMode.h"
#include "Rules/LLLamps.h"
#include "Rules/LLRaid.h"
#include "LLRoadGame.generated.h"

class ALLLamp; class ALLCart; class ALLSpider;

/**
 * 관문 G1(등길), G2(태우기), G3(첫 불빛).
 * 첫날 등 16개를 세우고, 이튿날 밤 빈것 하나의 처분을 정하고, 사흘째 아침 수레거미를 잡거나 방울을 따라가고, 저녁에 결과를 본다.
 * 하루를 시작할 때마다 저장한다.
 */
UCLASS()
class LASTLIGHT_API ALLRoadGame : public ALLGameMode
{
	GENERATED_BODY()
public:
	virtual void Tick(float Dt) override;
	virtual void Use() override;
	virtual void RaiseLight() override;
	virtual void Number(int32 I) override;
	virtual FString Prompt() const override;
	virtual FString Notebook() const override;
	virtual FString Choices() const override;
	virtual FString Caption() const override;

	enum class EStep : uint8 { Build, Walk, Dusk, Hunt, Weak, Homeward, Morning, Raid, Third };
	EStep Step = EStep::Build;
	FLLLamps Rules;
	FLLRaid Raid;
	UPROPERTY() TArray<TObjectPtr<ALLLamp>> Lamps;
	UPROPERTY() TObjectPtr<ALLCart> Cart;
	UPROPERTY() TObjectPtr<ALLSpider> Spider;
	TWeakObjectPtr<ALLFigure> Thing, Guard;
	TArray<TWeakObjectPtr<ALLFigure>> Porters;   // Raid.Porters 와 같은 순서
	FVector BellAt[2];
	bool bAsk = false, bLookedBack = false, bWantAsk = false, bLoaded = false;
	FVector Stand(int32 I) const;                 // 등 I 를 세울 때 서는 자리
	bool IsStiff() const { return Stiff > 0; }
	bool CanStrip() const;
	bool CanHook() const;
	int32 PorterHere() const;                     // 손이 닿는 곳의 짐꾼. 없으면 -1
	FVector SafeSpot(const FVector& From) const;  // 가장 가까운 켜진 등 밑
	const TArray<FString>& Guests() const { return Seats; }

protected:
	virtual void NewRun(int32 Seed) override;
	virtual void SaveJournal() override;
	virtual LLWorld::FLand Land() const override;

private:
	void Tell(const FString& Key, TFunction<void()> Then = nullptr);
	void Arrive(const FString& Title, const FString& Note, const TArray<FString>& Who, TFunction<void()> Then);
	void Bend();
	void PlaceLamps();
	void ShowLamps(bool bInstant);
	bool Load();
	void Checkpoint(int32 Day);
	void StartDusk();
	void StartHunt();
	void GoHome();
	void Fall();
	void StartMorning();
	void StartRaid();
	void StartBells();
	void EndRaid(bool bFell);
	void StartThird();
	void Finish();
	void ShowSummary();
	void TickBuild(float Dt);
	void TickHunt(float Dt);
	void TickRaid(float Dt);
	bool NearTo(const FVector& P, float Range) const;
	bool Facing(const FVector& P, float Dot) const;
	FString Day() const;
	TArray<FLLLine> LinesOf(const FString& W) const;

	TMap<FString, TArray<FLLLine>> Book;
	TArray<FString> Seats;
	TWeakObjectPtr<ALLFigure> Friend;
	float SinceLast = 0, Stiff = 0, HuntOil = 0, WalkWait = 0, Sky = 0, Spread = -1;
	float SpiderAway = 0, ChargeWait = 0, GuardWait = 0, Stun = 0, RingShow = 0;
	float RingLeft[2] = {2, 3.5f};
	int32 WalkSaid = 0, Seed = 0, LastRing = -1;
	bool bKnocked = false, bFell = false, bGuardHurt = false, bRope = false;
};
